import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { expect, it } from 'vitest'
import { knowledgeEvidenceSchema } from '../../../shared/knowledge/knowledge-record'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('publishes forward-referenced records in one durable batch and replays its exact receipt', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const upload = z.object({ evidence: knowledgeEvidenceSchema }).parse(
      await fixture.store.attach(
        {
          requestId: fixture.fence().requestId,
          expectedVaultId: fixture.fence().expectedVaultId,
          filename: 'replay-decision.txt',
          attribution: 'Seeded owner source',
          offset: 0,
          bytesBase64: Buffer.from(
            'Keep live tests until the replay case is selected by CI.'
          ).toString('base64'),
          final: true
        },
        fixture.access
      )
    )
    const input = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      items: [
        {
          key: 'decision',
          kind: 'claim',
          input: {
            claim_kind: 'decision',
            assertion_origin: 'source',
            body: 'Keep live tests until the replay case is selected by CI.',
            entities: ['@project'],
            source_page: '@source',
            evidence: [upload.evidence]
          }
        },
        {
          key: 'discussion',
          kind: 'relationship',
          input: {
            from: '@source',
            to: '@project',
            label: 'discusses',
            body: 'The source discusses replay cutover.',
            evidence: [upload.evidence]
          }
        },
        {
          key: 'source',
          kind: 'page',
          input: {
            title: 'Batch source',
            type: 'source',
            body: '[[@project|Cutover guide]]',
            fields: { provider: 'fixture', source_key: '@project' },
            evidence: [upload.evidence]
          }
        },
        {
          key: 'project',
          kind: 'page',
          input: {
            title: 'Replay cutover',
            type: 'project',
            body: 'Keep live and replay selection equivalent.',
            dependencies: ['@source']
          }
        }
      ]
    })
    const before = JSON.parse(await readFile(join(fixture.folder, 'vault.json'), 'utf8'))
    const receipt = await fixture.store.mutate(input, fixture.access)
    expect(receipt).toMatchObject({
      state: 'published',
      operation: 'publish_batch',
      git: { state: 'committed' }
    })
    expect(receipt.items?.map((record) => record.key)).toEqual([
      'decision',
      'discussion',
      'source',
      'project'
    ])
    const plan = fixture.journal.mutation(input.requestId)!.plan
    expect(plan.changes).toHaveLength(5)
    expect(plan.before.generation).toBe(before.generation)
    expect(plan.after.generation).toBe(before.generation + 1)
    const catalog = await fixture.store.read(fixture.access)
    expect(catalog.current).toHaveLength(4)
    expect(catalog.diagnostics).toEqual([])
    const project = catalog.current.find((record) => record.metadata.title === 'Replay cutover')!
    const source = catalog.current.find((record) => record.metadata.title === 'Batch source')!
    const decision = catalog.current.find((record) => record.metadata.kind === 'claim')!
    const discussion = catalog.current.find((record) => record.metadata.kind === 'relationship')!
    expect(decision.metadata).toMatchObject({
      entities: [project.metadata.id],
      source_page: source.metadata.id
    })
    expect(discussion.metadata).toMatchObject({ from: source.metadata.id, to: project.metadata.id })
    expect(project.metadata.dependencies).toEqual([source.metadata.id])
    expect(source.metadata.fields).toEqual({ provider: 'fixture', source_key: project.metadata.id })
    expect(source.body).toBe(`[[${project.metadata.id}|Cutover guide]]`)
    const manifest = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    await fixture.reopen()
    expect(await fixture.store.mutate(input, fixture.access)).toEqual(receipt)
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(manifest)
    const edit = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      items: [
        {
          key: 'decision',
          kind: 'claim',
          input: { ...fixture.target(decision), body: 'Also run a deliberate failing replay case.' }
        },
        {
          key: 'project',
          kind: 'page',
          input: {
            ...fixture.target(project),
            body: 'The CI replay case and negative case are documented.'
          }
        }
      ]
    })
    const edited = await fixture.store.mutate(edit, fixture.access)
    expect(edited.items?.map((record) => [record.key, record.id, record.revision])).toEqual([
      ['decision', decision.metadata.id, 2],
      ['project', project.metadata.id, 2]
    ])
    const updated = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === decision.metadata.id
    )!
    expect(updated.metadata.recorded_at).toBe(decision.metadata.recorded_at)
    expect(updated.metadata.evidence).toEqual(decision.metadata.evidence)
    expect(updated.metadata.entities).toEqual([project.metadata.id])
    await expect(
      fixture.store.mutate(edit, { ...fixture.access, writesEnabled: false })
    ).rejects.toThrow('writes are disabled')
  } finally {
    await fixture.close()
  }
})

it('rejects invalid batches without saving an item, advancing the checkpoint or journaling a partial plan', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const original = await fixture.page('Existing guide')
    await fixture.store.savePage(
      { ...fixture.fence(), ...fixture.target(original), body: '[[Missing page]]' },
      fixture.access
    )
    const existing = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === original.metadata.id
    )!
    const before = await readFile(join(fixture.folder, 'vault.json'), 'utf8')
    const page = {
      key: 'new_page',
      kind: 'page',
      input: { title: 'Must not be partially saved', type: 'project', body: 'Unsaved.' }
    }
    const batches = [
      [
        page,
        {
          key: 'missing',
          kind: 'page',
          input: { title: 'Missing reference', type: 'project', body: '[[@absent|Missing page]]' }
        }
      ],
      [
        page,
        {
          key: 'stale',
          kind: 'page',
          input: { ...fixture.target(existing), expectedHash: '0'.repeat(16), body: 'Stale edit.' }
        }
      ],
      [
        page,
        {
          key: 'unretained',
          kind: 'claim',
          input: {
            claim_kind: 'fact',
            assertion_origin: 'source',
            body: 'Unsupported source.',
            evidence: [{ path: 'artifacts/missing.txt', sha256: '0'.repeat(64) }]
          }
        }
      ],
      [
        page,
        {
          key: 'unavailable',
          kind: 'claim',
          input: {
            claim_kind: 'fact',
            assertion_origin: 'source',
            body: 'Missing structured reference.',
            entities: ['missing'],
            evidence: [{ path: 'artifacts/missing.txt', sha256: '0'.repeat(64) }]
          }
        }
      ],
      [
        { key: 'one', kind: 'page', input: { ...fixture.target(existing), body: 'One.' } },
        { key: 'two', kind: 'page', input: { ...fixture.target(existing), body: 'Two.' } }
      ]
    ]
    for (const items of batches) {
      const input = knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'publish_batch',
        items
      })
      await expect(fixture.store.mutate(input, fixture.access)).rejects.toThrow()
      expect(fixture.journal.mutation(input.requestId)).toBeNull()
      expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(before)
      expect(
        (await fixture.store.read(fixture.access)).current.map((record) => record.metadata.id)
      ).toEqual([existing.metadata.id])
    }
    const oversizedPage = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      items: [
        page,
        {
          key: 'large',
          kind: 'page',
          input: { title: 'Large page', type: 'project', body: 'x'.repeat(25000) }
        }
      ]
    })
    expect(await fixture.store.mutate(oversizedPage, fixture.access)).toMatchObject({
      state: 'rejected',
      budget: { pages: [{ title: 'Large page', budgetChars: 24000 }] }
    })
    expect(fixture.journal.mutation(oversizedPage.requestId)).toBeNull()
    expect(await readFile(join(fixture.folder, 'vault.json'), 'utf8')).toBe(before)
    expect(() =>
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'publish_batch',
        items: [page, page]
      })
    ).toThrow('Duplicate batch key')
    expect(() =>
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'publish_batch',
        items: [
          { ...page, input: { ...page.input, metadata: { description: '🌱'.repeat(270000) } } }
        ]
      })
    ).toThrow('exceeds 1 MiB')
    const repair = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'publish_batch',
      items: [
        {
          key: 'guide',
          kind: 'page',
          input: { ...fixture.target(existing), body: 'Fixed the missing link.' }
        }
      ]
    })
    expect(await fixture.store.mutate(repair, fixture.access)).toMatchObject({ state: 'published' })
    expect((await fixture.store.read(fixture.access)).diagnostics).toEqual([])
  } finally {
    await fixture.close()
  }
})
