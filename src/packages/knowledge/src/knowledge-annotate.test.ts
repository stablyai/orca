import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeQuerySchema } from '../../../shared/knowledge/knowledge-query'
import { encodeKnowledgeRecord } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('journals metadata-only annotations with scoped references and verified evidence, preserving prose and lifecycle through replay', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const source = await fixture.page('Source garden', {}, ['OLD NAME'])
    const candidate = await fixture.page('Possible garden')
    const prior = await fixture.remember(source, 'Open the garden in spring.')
    const current = await fixture.remember(source, 'Open the garden in May.')
    const evidence = current.metadata.evidence!
    const annotate = (fields: Record<string, unknown>, target = current) =>
      knowledgeMutationSchema.parse({
        operation: 'annotate',
        ...fixture.fence(),
        ...fixture.target(target),
        reason: 'Reviewed context',
        ...fields
      })
    expect(() => annotate({ annotations: { body: 'Changed meaning' } })).toThrow()
    expect(() => annotate({ annotations: { lifecycle: 'active' } })).toThrow()
    expect(() => annotate({ annotations: {} })).toThrow('requires')
    await expect(
      fixture.store.mutate(
        annotate({
          annotations: {
            continuity: [
              { id: candidate.metadata.id, relation: 'updates', basis: 'Same source', evidence }
            ]
          }
        }),
        fixture.access
      )
    ).rejects.toThrow('claim annotation reference')
    await expect(
      fixture.store.mutate(annotate({ entities: ['unavailable-other-partition'] }), fixture.access)
    ).rejects.toThrow('reference')
    await expect(
      fixture.store.mutate(
        annotate(
          {
            annotations: {
              identity: {
                status: 'partial',
                context: 'Unresolved',
                candidates: [{ id: 'outside-this-partition', basis: 'Similar label', evidence }]
              }
            }
          },
          source
        ),
        fixture.access
      )
    ).rejects.toThrow('page annotation reference')
    const invalidEvidence = [{ ...evidence[0]!, source: '0'.repeat(64) }]
    await expect(
      fixture.store.mutate(
        annotate({
          annotations: {
            attribution_confidence: {
              level: 'low',
              basis: 'Uncertain speaker',
              evidence: invalidEvidence
            }
          }
        }),
        fixture.access
      )
    ).rejects.toThrow()
    expect(
      (await fixture.store.read(fixture.access)).current.find(
        (record) => record.metadata.id === current.metadata.id
      )!.raw
    ).toBe(current.raw)
    const input = annotate({
      annotations: {
        source_page: source.metadata.id,
        attribution_confidence: {
          level: 'medium',
          basis: 'Speaker attribution is uncertain',
          evidence
        },
        continuity: [
          {
            id: prior.metadata.id,
            relation: 'updates',
            basis: 'Later owner clarification',
            evidence
          }
        ]
      },
      entities: [candidate.metadata.id],
      addEvidence: evidence
    })
    const receipt = await fixture.store.mutate(input, fixture.access)
    expect(receipt.state).toBe('published')
    await fixture.reopen()
    expect(await fixture.store.mutate(input, fixture.access)).toEqual(receipt)
    const annotated = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === current.metadata.id
    )!
    expect(annotated.body).toBe('Open the garden in May.')
    expect(annotated.metadata).toMatchObject({
      id: current.metadata.id,
      revision: 2,
      lifecycle: 'active',
      source_page: source.metadata.id,
      entities: [candidate.metadata.id],
      continuity: [{ id: prior.metadata.id, relation: 'updates' }]
    })
    expect(annotated.metadata.evidence).toHaveLength(1)
    await expect(
      fixture.store.mutate({ ...input, requestId: fixture.fence().requestId }, fixture.access)
    ).rejects.toThrow('changed')
    const aliases = annotate(
      {
        aliases: { remove: ['old name'], add: ['EMAIL:garden@example.test'] },
        annotations: {
          identity: {
            status: 'partial',
            context: 'Possible duplicate',
            candidates: [{ id: candidate.metadata.id, basis: 'Matching fixture contact', evidence }]
          }
        }
      },
      source
    )
    await fixture.store.mutate(aliases, fixture.access)
    const page = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === source.metadata.id
    )!
    expect(page.body).toBe('## State\nSource garden state.')
    expect(page.metadata.aliases).toEqual(['EMAIL:garden@example.test'])
    const withdrawn = await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'withdraw',
        ...fixture.fence(),
        ...fixture.target(annotated),
        reason: 'Retracted'
      }),
      fixture.access
    )
    const historyRecord = (await fixture.store.read(fixture.access)).records.find(
      (record) => record.metadata.id === annotated.metadata.id
    )!
    expect(historyRecord.metadata.revision).toBe(withdrawn.items![0]!.revision)
    await fixture.store.mutate(
      annotate({ annotations: { record_class: 'fixture' } }, historyRecord),
      fixture.access
    )
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({
          operation: 'records',
          lifecycle: 'all',
          query: current.metadata.id
        }),
        fixture.access
      )
    ).toMatchObject({ total: 0 })
    const annotationOnly = { ...page.metadata }
    delete annotationOnly.evidence
    await writeFile(
      join(fixture.folder, 'private', page.path),
      encodeKnowledgeRecord(annotationOnly, page.body)
    )
    expect(
      (await fixture.store.read(fixture.access)).current.some(
        (record) => record.metadata.id === page.metadata.id
      )
    ).toBe(true)
    const citation = page.metadata.identity!.candidates![0]!.evidence[0]!
    const descriptorPath = join(
      fixture.folder,
      'private',
      'artifacts',
      'sources',
      `${citation.source}.json`
    )
    const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'))
    await writeFile(join(fixture.folder, 'private', descriptor.path), 'Tampered source')
    const catalog = await fixture.store.read(fixture.access)
    expect(catalog.invalidEvidenceIds.has(page.metadata.id)).toBe(true)
    expect(catalog.current.some((record) => record.metadata.id === page.metadata.id)).toBe(false)
  } finally {
    await fixture.close()
  }
})
