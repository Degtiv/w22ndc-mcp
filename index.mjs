import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { GameClient, GameError } from './game.mjs';
import { wave } from './speedlink.mjs';
import pkg from './package.json' with {type:'json'};

const {values} = parseArgs({options:{
  server:{type:'string', default:'http://127.0.0.1:18080'},
  'session-dir':{type:'string', default:join(homedir(), '.w22ndc', 'sessions')},
  credentials:{type:'string'}, version:{type:'boolean'}, help:{type:'boolean'}, 'list-tools':{type:'boolean'}
}});
if (values.help || values.version) {
  console.log(values.help ? 'w22ndc-mcp [--server URL] [--session-dir DIR] [--credentials FILE] [--list-tools] [--version]' : pkg.version);
  process.exit(0);
}
if (values['list-tools']) {
  const {Client} = await import('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport} = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const probe = new Client({name:'w22ndc-discovery',version:pkg.version});
  try {
    await probe.connect(new StdioClientTransport({command:process.execPath,args:process.argv.slice(1).filter(arg => arg !== '--list-tools')}));
    console.log(JSON.stringify({serverInfo:probe.getServerVersion(), ...(await probe.listTools())}, null, 2));
  } finally { await probe.close(); }
  process.exit(0);
}
const game = new GameClient(values.server, resolve(values['session-dir']), values.credentials && resolve(values.credentials));
const mcp = new McpServer({name:pkg.name, version:pkg.version}, {
  instructions:'Управление игровой симуляцией W22NDC. Сначала прочитайте units и видимую телеметрию игрока. Сопоставляйте принятый orderId с фактическим результатом. https://w22ndc.sknt.ru/mcp/'
});
const id = z.uuid().describe('UUID игры из create_game или от игрока.');
const unit = z.string().min(1).max(64).describe('Точное значение units[].id для присутствующего дрона.');
const mission = z.enum(['recon','assembly','training-range','wave-speedlink','part-condition','camera-training','recovery']);
const channel = z.enum(['http','ws']).default('http').describe('ws требует работающий WaveSpeedlink у адресата.');
const drone = {gameId:id, unitId:unit};
const pile = z.number().int().positive();
const partIds = z.array(z.string().min(1)).min(1);
const target = z.strictObject({x:z.number(), y:z.number(), z:z.number().min(0).max(120).optional()}).describe('Метры. +X на восток, +Y вниз. Без z сохраняется текущая высота.');
const order = z.discriminatedUnion('type', [
  z.strictObject({type:z.literal('GO'), target}),
  z.strictObject({type:z.literal('TURN'), headingRadians:z.number()}),
  z.strictObject({type:z.literal('FACE_PILE'), pileId:pile.optional()}),
  ...['INSPECT','TAKE'].map(type => z.strictObject({type:z.literal(type), pileId:pile})),
  ...['PUT_CARGO','PUT_GROUND','HITCH','DETACH','UNLOAD','FIRE'].map(type => z.strictObject({type:z.literal(type)})),
  z.strictObject({type:z.literal('REPAIR'), targetUnitId:unit, partIds:partIds.max(2)})
]);
function register(name, description, fields, run, readOnly = false) {
  mcp.registerTool(name, {description, inputSchema:z.strictObject(fields), annotations:{readOnlyHint:readOnly}}, async (args, {signal}) => {
    try {
      const value = await run(args, signal);
      return {structuredContent:value, content:[{type:'text', text:JSON.stringify(value)}]};
    } catch (error) {
      const known = error instanceof GameError;
      const value = {error:known ? error.code : 'ADAPTER_ERROR', message:known ? error.message : 'Не удалось обработать ответ игры.'};
      if (known && error.status) value.status = error.status;
      return {isError:true, structuredContent:value, content:[{type:'text', text:JSON.stringify(value)}]};
    }
  });
}
const route = (u, suffix) => '/units/' + encodeURIComponent(u) + suffix;
register('server_version','Версия, номер сборки и SHA выбранного игрового сервера.',{}, (_,s) => game.request('version','GET',undefined,undefined,s), true);
register('create_game','Создать отдельную учебную игру. Сохраняет полномочия локально и возвращает gameId и persisted.',{mission}, ({mission},s) => game.create(mission,s));
const view = ({gameId},s) => game.player(gameId,'','GET',undefined,s);
register('connect_game','Проверить полномочия из локального файла игрока или сохранённой сессии. Возвращает текущие units и state.',{gameId:id}, view, true);
register('get_game','Свежая телеметрия игрока, доступные дроны и приказы. Применяется и после перезапуска адаптера.',{gameId:id}, view, true);
register('scan_locator','Получить tick и текущие видимые объекты в метрах. Снимок может изменить прогресс миссии.',{...drone, transport:channel},
  (a,s) => a.transport === 'ws' ? wave(game,'scan',a,s) : game.player(a.gameId,route(a.unitId,'/locator/scan'),'POST',undefined,s));
register('send_order','Передать универсальный приказ дрону с этим действием в units[].orders. Результат постановки в очередь — orderId.',{...drone, transport:channel, order},
  (a,s) => a.transport === 'ws' ? wave(game,'order',a,s) : game.player(a.gameId,route(a.unitId,'/orders'),'POST',a.order,s));
register('cancel_orders','Отменить активный и ожидающие приказы указанного дрона.',{...drone, transport:channel}, async (a,s) => {
  if (a.transport === 'ws') return wave(game,'cancel',a,s);
  await game.player(a.gameId,route(a.unitId,'/orders'),'DELETE',undefined,s);
  return {cancelled:true};
});
register('workshop_action','Вызов сборщика или сборка на базе. Возвращает orderId операции мастерской.',{gameId:id, action:z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('DEPLOY_COLLECTOR')}), z.strictObject({type:z.literal('ASSEMBLE'),partIds:partIds.optional()})
])}, (a,s) => game.player(a.gameId,'/workshop/actions','POST',a.action,s));
register('speedlink_snapshot','Один полный снимок доступных групп WaveSpeedlink, без захвата управления. Строки протокола содержат сантиметры.',{
  ...drone, mask:z.number().int().min(1).max(127).default(71)
}, (a,s) => wave(game,'snapshot',a,s), true);
const axis = z.number().int().min(-100).max(100);
register('speedlink_move','Передавать вектор движения по WaveSpeedlink с частотой 20 Гц заданное время, отправить нулевой ввод и освободить канал.',{
  ...drone, x:axis, y:axis, climb:axis.default(0), durationMs:z.number().int().min(50).max(2000)
}, (a,s) => wave(game,'move',a,s));
await mcp.connect(new StdioServerTransport());
