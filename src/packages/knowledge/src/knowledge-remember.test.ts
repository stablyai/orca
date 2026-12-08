import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeStore } from './knowledge-store'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'

it('retains verified excerpts and replays remembered claims without duplicating or creating entities', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-remember-'))
  let registry: KnowledgeRegistry | null = null
  let store: KnowledgeStore | null = null
  try {
    const folder = join(directory, 'vault')
    await mkdir(folder)
    registry = await KnowledgeRegistry.open(join(directory, 'registry'), true)
    if (!registry) {
      throw new Error('Registry did not initialize')
    }
    const configured = await registry.configure({
      botId: 'garden-bot',
      folder,
      create: false,
      writesEnabled: true,
      expectedRevision: null,
      requestId: '123e4567-e89b-42d3-a456-426614174000'
    })
    const opened = await openKnowledgeStoreLocation(
      configured.binding,
      configured.manifest,
      configured.statePath
    )
    store = new KnowledgeStore(folder, opened)
    const access = {
      agentId: 'garden-bot',
      scope: { visibility: 'private' as const },
      writesEnabled: true,
      assertCurrent: () => {}
    }
    const fingerprint = (await store.read(access)).ontology!.fingerprint
    const pageReceipt = await store.savePage(
      {
        requestId: '123e4567-e89b-42d3-a456-426614174001',
        expectedVaultId: configured.binding.vaultId,
        expectedOntologyFingerprint: fingerprint,
        title: 'Community garden',
        type: 'project',
        body: '## State\nPlanning.'
      },
      access
    )
    const input = knowledgeRememberSchema.parse({
      requestId: '123e4567-e89b-42d3-a456-426614174002',
      attribution: 'Owner conversation',
      excerpt: 'We decided to plant Community garden in spring.',
      items: [{ text: 'Plant Community garden in spring.', kind: 'decision', origin: 'source' }]
    })
    const receipt = await store.remember(input, access)
    expect(await store.remember(input, access)).toEqual(receipt)
    expect(receipt.state).toBe('published')
    expect(receipt.impact).toEqual([
      { item: 0, id: receipt.items![0]!.id, state: 'inserted', subjectState: 'linked' }
    ])
    const catalog = await store.read(access)
    expect(catalog.current).toHaveLength(2)
    const claim = catalog.current.find((record) => record.metadata.kind === 'claim')!
    expect(claim.metadata.entities).toEqual([pageReceipt.items![0]!.id])
    expect(claim.body).toBe('Plant Community garden in spring.')
    expect(catalog.invalidEvidenceIds.size).toBe(0)
    expect(catalog.evidence.get(claim.path)).toHaveLength(1)
    expect(
      await readFile(
        join(folder, 'private/artifacts/123e4567-e89b-42d3-a456-426614174002/excerpt.txt'),
        'utf8'
      )
    ).toBe(input.excerpt)
    const duplicate = await store.remember(
      { ...input, requestId: '123e4567-e89b-42d3-a456-426614174003' },
      access
    )
    expect(duplicate.items).toEqual([])
    expect(duplicate.impact).toMatchObject([{ state: 'duplicate' }])
    expect((await store.read(access)).current).toHaveLength(2)
    expect(
      knowledgeRememberSchema.safeParse({
        ...input,
        items: [{ ...input.items[0], origin: 'agent_inference' }]
      }).success
    ).toBe(false)
    const invalidId = '123e4567-e89b-42d3-a456-426614174004'
    await expect(
      store.remember(
        {
          ...input,
          requestId: invalidId,
          items: [{ ...input.items[0]!, occurred_at: '2026-02-30' }]
        },
        access
      )
    ).rejects.toThrow('invalid dates')
    expect(opened.journal.mutation(invalidId)).toBeNull()
  } finally {
    store?.close()
    registry?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
