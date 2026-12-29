import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { format } from 'oxfmt'
import {
  loadRepoTypeScriptModules,
  REPO_ROOT
} from '../../../plugin-authoring/generated-contracts/plugin-schema-module-loader.mjs'

const FILE = 'docs/schemas/settings/settings.schema.json'
const WRITE_COMMAND =
  'node config/scripts/static-analysis/ratchets/settings/check-settings-schema-ratchet.mjs --write'
const { settings } = loadRepoTypeScriptModules({
  settings: 'src/shared/settings/settings-file/portable-settings.ts'
})
const properties = { $schema: { description: 'Editor schema URL. Orca ignores this property.' } }
for (const [key, { name, check }] of Object.entries(settings.PORTABLE_SETTINGS)) {
  const { schema } = check
  properties[name] = schema.enum
    ? { ...schema, enum: schema.enum.map((value) => settings.toSettingsFileValue(key, value)) }
    : schema
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://raw.githubusercontent.com/stablyai/orca/main/${FILE}`,
  title: 'Orca settings',
  type: 'object',
  properties,
  additionalProperties: false
}
const config = JSON.parse(readFileSync(path.join(REPO_ROOT, '.oxfmtrc.json'), 'utf8'))
const { code, errors } = await format(FILE, JSON.stringify(schema), { ...config, endOfLine: 'lf' })
if (errors.length > 0) {
  throw new Error(errors.map(({ message }) => message).join('\n'))
}

const target = path.join(REPO_ROOT, FILE)
if (process.argv.includes('--write')) {
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, code)
} else if (!existsSync(target) || readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== code) {
  console.error(`${FILE} is out of date. Regenerate it with:\n${WRITE_COMMAND}`)
  process.exitCode = 1
}
