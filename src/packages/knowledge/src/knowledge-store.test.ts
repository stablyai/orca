import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeStore } from './knowledge-store'

it('saves fenced pages to the configured folder, replays one request, and rejects stale edits without an intent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-store-'))
  let registry: KnowledgeRegistry | null = null
  let store: KnowledgeStore | null = null
  try {
    const folder = join(directory, 'knowledge')
    await mkdir(folder)
    registry = await KnowledgeRegistry.open(join(directory, 'state'), true)
    if (!registry) {
      throw new Error('Registry did not initialize')
    }
    const configured = await registry.configure({
      botId: 'garden-bot',
      folder,
      expectedRevision: null,
      create: false,
      writesEnabled: true,
      requestId: '123e4567-e89b-42d3-a456-426614174000'
    })
    const location = await openKnowledgeStoreLocation(
      configured.binding,
      configured.manifest,
      configured.statePath
    )
    registry.ready(configured.binding.vaultId)
    store = new KnowledgeStore(folder, location)
    const access = {
      agentId: 'garden-bot',
      scope: { visibility: 'private' as const },
      writesEnabled: true,
      assertCurrent: () => {}
    }
    const catalog = await store.read(access)
    const input = {
      requestId: '123e4567-e89b-42d3-a456-426614174001',
      expectedVaultId: configured.binding.vaultId,
      expectedOntologyFingerprint: catalog.ontology!.fingerprint,
      title: 'Community garden',
      type: 'project',
      body: '## State\nPlanting starts in spring.\n',
      metadata: { custom: { attribution: 'Owner planning session' } }
    }
    const receipt = await store.savePage(input, access)
    const repeated = await store.savePage(input, access)
    expect(receipt.state).toBe('published')
    expect(receipt.git.state).toBe('committed')
    expect(repeated.at).toBe(receipt.at)
    const saved = (await store.read(access)).current[0]!
    expect(saved.path).toBe('projects/community-garden.md')
    expect(saved.metadata.revision).toBe(1)
    expect(saved.metadata.custom).toEqual({ attribution: 'Owner planning session' })
    expect(saved.body).toBe('## State\nPlanting starts in spring.\n')
    expect(
      (await readFile(join(folder, 'private', saved.path), 'utf8')).split('---\n').at(-1)
    ).toBe('## State\nPlanting starts in spring.\n')
    const update = {
      requestId: '123e4567-e89b-42d3-a456-426614174002',
      expectedVaultId: input.expectedVaultId,
      expectedOntologyFingerprint: input.expectedOntologyFingerprint,
      id: saved.metadata.id,
      expectedRevision: 1,
      expectedHash: saved.hash,
      body: '## State\nPlanting is complete.\n'
    }
    const lock = join(folder, '.git', 'index.lock')
    await writeFile(lock, 'Fixture-owned Git lock')
    const waiting = await store.savePage(update, access)
    expect(waiting.state).toBe('published')
    expect(waiting.git.state).toBe('pending')
    const staleId = '123e4567-e89b-42d3-a456-426614174003'
    await expect(store.savePage({ ...update, requestId: staleId }, access)).rejects.toThrow(
      'Stale Knowledge page revision or hash'
    )
    expect(location.journal.mutation(staleId)).toBeNull()
    const current = (await store.read(access)).current[0]!
    expect(current.metadata.revision).toBe(2)
    expect(current.metadata.custom).toEqual({ attribution: 'Owner planning session' })
    expect(current.body).toBe('## State\nPlanting is complete.\n')
    await rm(lock)
    await store.read(access)
    expect(location.journal.mutation(update.requestId)?.receipt.git.state).toBe('committed')
    await expect(
      store.savePage(
        { ...input, requestId: '123e4567-e89b-42d3-a456-426614174004' },
        { ...access, writesEnabled: false }
      )
    ).rejects.toThrow('writes are disabled')
  } finally {
    store?.close()
    registry?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
