import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = dirname(fileURLToPath(import.meta.url));
const output = await build({
  absWorkingDir:root, entryPoints:['index.mjs'], bundle:true, platform:'node', format:'esm',
  target:'node22.15', write:false, metafile:true, legalComments:'inline',
  banner:{js:"import {createRequire as createNodeRequire} from 'node:module'; const require = createNodeRequire(import.meta.url);"}
});
const packages = new Set();
for (const path of Object.keys(output.metafile.inputs)) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(path);
  if (match) packages.add(match[1]);
}
const notices = [];
for (const path of [...packages].sort()) {
  const dir = join(root,path);
  const files = (await readdir(dir)).filter(name => /^(license|licence|copying|notice)(\..*)?$/i.test(name));
  if (!files.length) throw new Error('Review distribution license for ' + path);
  for (const file of files.sort()) notices.push(path + '/' + file + '\n' + await readFile(join(dir,file),'utf8'));
}
const artifact = output.outputFiles[0].text + '\n/*!\n' + notices.join('\n\n').replaceAll('*/','* /') + '\n*/\n';
const dist = join(root,'dist');
await mkdir(dist,{recursive:true});
await writeFile(join(dist,'w22ndc-mcp.mjs'), artifact);
await writeFile(join(dist,'SHA256SUMS'), createHash('sha256').update(artifact).digest('hex') + '  w22ndc-mcp.mjs\n');
