import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  agentModelCatalogInputStamp,
  providerCatalogStoreDigest
} from './agent-model-catalog-input-stamp'

let folder: string | undefined

afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
  folder = undefined
})

it('expires the Pi catalog stamp when models-store.json changes, not when only its refresh clock does', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-pi-models-store-'))
  const store = join(folder, 'models-store.json')
  const write = (models: unknown[], checkedAt: number) =>
    writeFile(store, JSON.stringify({ radius: { models, checkedAt } }))
  const stamp = () =>
    agentModelCatalogInputStamp({
      command: process.execPath,
      cwd: folder!,
      env: {},
      configFiles: [store],
      configDigest: providerCatalogStoreDigest
    })

  await write([{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }], 1)
  const unchanged = await stamp()
  await write([{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }], 2)
  expect(await stamp()).toBe(unchanged)
  await write([{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5 (TEE)' }], 3)
  expect(await stamp()).not.toBe(unchanged)
})
