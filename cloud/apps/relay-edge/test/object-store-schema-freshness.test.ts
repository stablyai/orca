import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { relayObjectStoreSchema, renderObjectStoreSchemaModule } from './object-store-schema'

const GENERATED = new URL('../src/object-store-schema.generated.ts', import.meta.url)

it('matches the generated object-store schema to the relay tables', async () => {
  const generated = readFileSync(GENERATED, 'utf8')
  expect(generated).toBe(renderObjectStoreSchemaModule(await relayObjectStoreSchema()))
})

it('exits non-zero and writes nothing when --check finds drift', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const generatedPath = join(here, '..', 'src', 'object-store-schema.generated.ts')
  const before = readFileSync(generatedPath, 'utf8')
  // Append drift in a temp copy of the generator inputs is avoided by pointing the real
  // generator at the real file: drift is simulated with a stale-body env override below.
  // Why: the pnpm .bin/tsx shim is not directly spawnable on Windows, so load tsx through node.
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(here, 'generate-object-store-schema.ts'), '--check'],
    {
      cwd: join(here, '..'),
      encoding: 'utf8',
      env: { ...process.env, ORCA_FAKE_OBJECT_STORE_DRIFT: '1' }
    }
  )
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('does not match the relay schema')
  expect(readFileSync(generatedPath, 'utf8')).toBe(before)
})
