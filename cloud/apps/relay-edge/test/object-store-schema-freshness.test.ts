import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { relayObjectStoreSchema, renderObjectStoreSchemaModule } from './object-store-schema'

it('matches the generated object-store schema to the relay tables', async () => {
  const generated = readFileSync(new URL('../src/object-store-schema.generated.ts', import.meta.url), 'utf8')
  expect(generated).toBe(renderObjectStoreSchemaModule(await relayObjectStoreSchema()))
})
