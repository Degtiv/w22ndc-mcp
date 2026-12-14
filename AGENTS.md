# Правила выпуска

- Используй общую версию артефактов W22NDC. Тег, `--version` и `serverInfo.version` имеют вид `0.0.24-00`. Версия для npm в этом примере имеет вид `0.0.24-r.0`. Обновляй обе npm-записи скриптом `server/tools/artifact-versions.mjs --sync`. [Общие правила](https://github.com/degtech-official/w22ndc/blob/main/docs/artifact-versioning.md)
- Собирай адаптер и проверяй его на сервере целевой версии. Обновляй хеш и схему `tools/list` на портале из публикуемого файла.
