import { mkdtemp, mkdir, rm, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeStoreLocation } from './knowledge-store-location'

it('uses the configured computer folder and never recreates a lost registered store', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-folder-'))
  let registry: KnowledgeRegistry | null = null
  try {
    const state = join(directory, 'state')
    expect(await KnowledgeRegistry.open(state)).toBeNull()
    await expect(lstat(state)).rejects.toMatchObject({ code: 'ENOENT' })
    const folder = join(directory, 'my-knowledge')
    await mkdir(folder)
    registry = await KnowledgeRegistry.open(state, true)
    if (!registry) {
      throw new Error('Registry was not created')
    }
    const configured = await registry.configure({
      botId: 'garden-bot',
      folder,
      expectedRevision: null,
      create: false,
      writesEnabled: true,
      requestId: '123e4567-e89b-42d3-a456-426614174000'
    })
    const store = await openKnowledgeStoreLocation(
      configured.binding,
      configured.manifest,
      configured.statePath
    )
    store.db.close()
    registry.ready(configured.binding.vaultId)
    expect(registry.binding('garden-bot')?.folder).toBe(folder)
    expect(registry.binding('garden-bot')?.state).toBe('ready')
    const shared = await registry.configure({
      botId: 'second-bot',
      folder,
      expectedRevision: null,
      create: false,
      writesEnabled: false,
      requestId: '123e4567-e89b-42d3-a456-426614174001'
    })
    expect(shared.binding.vaultId).toBe(configured.binding.vaultId)
    await rm(folder, { recursive: true })
    const binding = registry.binding('garden-bot')!
    await expect(
      openKnowledgeStoreLocation(binding, configured.manifest, configured.statePath)
    ).rejects.toThrow('will not be recreated empty')
    await expect(lstat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
    registry.close()
    registry = null
    await rm(join(state, 'registry.sqlite'))
    await expect(KnowledgeRegistry.open(state)).rejects.toThrow('registry disappeared')
  } finally {
    registry?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
