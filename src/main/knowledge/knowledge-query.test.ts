import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeStore } from './knowledge-store'

it('searches only the selected partition and quotes untrusted FTS input instead of executing its syntax', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-query-'))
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
    store = new KnowledgeStore(
      folder,
      await openKnowledgeStoreLocation(
        configured.binding,
        configured.manifest,
        configured.statePath
      )
    )
    const owner = {
      agentId: 'garden-bot',
      scope: { visibility: 'private' as const },
      writesEnabled: true,
      assertCurrent: () => {}
    }
    const conversation = {
      ...owner,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '123e4567-e89b-42d3-a456-426614174001'
      }
    }
    const fingerprint = (await store.read(owner)).ontology!.fingerprint
    const input = {
      requestId: '123e4567-e89b-42d3-a456-426614174002',
      expectedVaultId: configured.binding.vaultId,
      expectedOntologyFingerprint: fingerprint,
      title: 'Secret garden',
      type: 'project',
      body: 'Private planning details.',
      tags: ['selected'],
      aliases: ['garden']
    }
    await store.savePage(input, owner)
    await store.savePage(
      {
        ...input,
        requestId: '123e4567-e89b-42d3-a456-426614174003',
        title: 'Public garden',
        body: 'A shared planting discussion.'
      },
      conversation
    )
    expect(
      await store.query(
        { operation: 'grep', query: 'garden', mode: 'all', limit: 10, offset: 0 },
        conversation
      )
    ).toMatchObject({
      total: 1,
      records: [{ title: 'Public garden' }],
      coverage: { complete: true }
    })
    expect(await store.query({ operation: 'lookup', query: 'GARDEN' }, owner)).toMatchObject({
      state: 'found',
      total: 1,
      records: [{ title: 'Secret garden' }]
    })
    expect(
      await store.query(
        { operation: 'grep', query: 'garden OR nonexistent', mode: 'all', limit: 10, offset: 0 },
        owner
      )
    ).toMatchObject({ total: 0, records: [] })
    await expect(
      store.query({ operation: 'records', limit: 10, offset: 0, snapshot: '0'.repeat(64) }, owner)
    ).rejects.toThrow('snapshot changed')
    await store.savePage(
      {
        ...input,
        requestId: '123e4567-e89b-42d3-a456-426614174004',
        title: 'Garden missing',
        tags: ['excluded'],
        body: 'Garden missing.'
      },
      owner
    )
    expect(
      await store.query(
        {
          operation: 'grep',
          query: 'garden missing',
          mode: 'default',
          tag: 'selected',
          limit: 10,
          offset: 0
        },
        owner
      )
    ).toMatchObject({
      total: 1,
      records: [{ title: 'Secret garden', score: expect.closeTo(0.0000020263157894736845, 12) }]
    })
    const privateRecord = (await store.read(owner)).current.find(
      (record) => record.metadata.title === 'Secret garden'
    )!
    await expect(
      store.query(
        { operation: 'record', id: privateRecord.metadata.id, offset: 0, maxChars: 12000 },
        conversation
      )
    ).rejects.toThrow('unavailable in this partition')
  } finally {
    store?.close()
    registry?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
