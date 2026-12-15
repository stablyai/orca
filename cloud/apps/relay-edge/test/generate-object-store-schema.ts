import { readFileSync, writeFileSync } from 'node:fs'
import { relayObjectStoreSchema, renderObjectStoreSchemaModule } from './object-store-schema'

const FILE = new URL('../src/object-store-schema.generated.ts', import.meta.url)
const check = process.argv.includes('--check')
const update = process.env.UPDATE_OBJECT_STORE_SCHEMA === '1'

if (check || update) {
  const body = renderObjectStoreSchemaModule(await relayObjectStoreSchema())
  const current = readFileSync(FILE, 'utf8')
  if (current !== body) {
    if (check) {
      console.error(
        'object-store-schema.generated.ts does not match the relay schema. Regenerate with UPDATE_OBJECT_STORE_SCHEMA=1 ./node_modules/.bin/tsx test/generate-object-store-schema.ts'
      )
      process.exit(1)
    }
    writeFileSync(FILE, body)
  }
}
