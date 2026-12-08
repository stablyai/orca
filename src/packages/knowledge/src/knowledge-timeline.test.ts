import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { knowledgeQuerySchema } from '../../../shared/knowledge/knowledge-query'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

const resultSchema = z.object({
  items: z.array(
    z.object({
      record: z.object({ id: z.string() }),
      date: z.string(),
      summary: z.string(),
      claims: z.number().optional(),
      noteRecord: z.string().optional()
    })
  ),
  total: z.number(),
  snapshot: z.string(),
  nextOffset: z.number().nullable()
})

it('keeps projected dates scoped, precision-aware and snapshot-fenced through restart and withdrawal', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const entity = await fixture.page('Garden')
    const receipt = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Owner',
        excerpt: 'The garden opened on March 8. Review on March 9.',
        items: [
          {
            text: 'The garden opened on March 8.',
            kind: 'event',
            origin: 'source',
            subject: entity.metadata.id,
            occurred_at: '2026-03-08'
          },
          {
            text: 'Late review.',
            kind: 'decision',
            origin: 'source',
            subject: entity.metadata.id,
            occurred_at: '2026-03-09T06:30:00Z'
          },
          {
            text: 'Next review.',
            kind: 'commitment',
            origin: 'source',
            subject: entity.metadata.id,
            occurred_at: '2026-03-09T07:30:00Z',
            due_at: '2026-03-10'
          }
        ]
      }),
      fixture.access
    )
    const timeline = async (input: Record<string, unknown>, access = fixture.access) =>
      resultSchema.parse(
        await fixture.store.query(
          knowledgeQuerySchema.parse({ operation: 'timeline', ...input }),
          access
        )
      )
    const range = await timeline({
      since: '2026-03-08T12:00:00Z',
      until: '2026-03-08',
      entity: entity.metadata.id
    })
    expect(range.items.map((row) => row.date)).toEqual(['2026-03-08'])
    const zoned = await timeline({
      mode: 'day',
      date: '2026-03-08',
      week: true,
      timezone: 'America/Los_Angeles',
      entity: entity.metadata.id,
      order: 'asc'
    })
    expect(zoned.items.map((row) => row.date)).toEqual(['2026-03-08', '2026-03-09T06:30:00Z'])
    const first = await timeline({ entity: entity.metadata.id, order: 'asc', limit: 1 })
    expect(first.nextOffset).toBe(1)
    await fixture.reopen()
    expect(
      (
        await timeline({
          entity: entity.metadata.id,
          order: 'asc',
          limit: 1,
          offset: 1,
          snapshot: first.snapshot
        })
      ).items[0]!.date
    ).toBe('2026-03-09T06:30:00Z')
    await expect(
      timeline({
        entity: entity.metadata.id,
        order: 'desc',
        limit: 1,
        offset: 1,
        snapshot: first.snapshot
      })
    ).rejects.toThrow('selection changed')
    await expect(timeline({ entity: entity.metadata.id, offset: 1 })).rejects.toThrow(
      'observed snapshot'
    )
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({
          operation: 'timeline',
          mode: 'last_seen',
          entity: entity.metadata.id,
          until: '2026-03-09T07:00:00Z'
        }),
        fixture.access
      )
    ).toMatchObject({ last: { date: '2026-03-09T06:30:00Z' } })
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({
          operation: 'records',
          since: '2026-03-10',
          until: '2026-03-10',
          timeField: 'due_at'
        }),
        fixture.access
      )
    ).toMatchObject({ total: 1 })
    const conversation = {
      ...fixture.access,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '123e4567-e89b-42d3-a456-426614174000'
      }
    }
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({ operation: 'timeline', eligibility: 'include_inactive' }),
        conversation
      )
    ).toMatchObject({ total: 0, items: [] })
    const previous = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === receipt.items![1]!.id
    )!
    const corrected = await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'correct',
        ...fixture.fence(),
        ...fixture.target(previous),
        reason: 'Corrected review outcome',
        replacement: {
          kind: 'claim',
          claim_kind: 'decision',
          assertion_origin: 'source',
          body: 'Review complete.',
          evidence: previous.metadata.evidence,
          entities: [entity.metadata.id],
          occurred_at: '2026-03-09T06:30:00Z',
          expires_at: '2026-03-10T00:00:00Z'
        }
      }),
      fixture.access
    )
    const replacementId = corrected.items!.find((item) => item.id !== previous.metadata.id)!.id
    const historySelection = { entity: entity.metadata.id, kind: 'decision' }
    expect((await timeline(historySelection)).items).toEqual([])
    expect(
      (await timeline({ ...historySelection, eligibility: 'include_inactive' })).items
        .map((row) => row.record.id)
        .sort()
    ).toEqual([previous.metadata.id, replacementId].sort())
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({ operation: 'records', lifecycle: 'superseded' }),
        fixture.access
      )
    ).toMatchObject({ total: 1, records: [{ id: previous.metadata.id }] })
    await writeFile(join(fixture.folder, 'private', previous.path), previous.raw)
    expect(
      (await timeline({ ...historySelection, eligibility: 'include_inactive' })).items.map(
        (row) => row.record.id
      )
    ).toEqual([replacementId])
    const claim = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === receipt.items![0]!.id
    )!
    const original = claim.raw
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'withdraw',
        ...fixture.fence(),
        ...fixture.target(claim),
        reason: 'Retracted'
      }),
      fixture.access
    )
    await writeFile(join(fixture.folder, 'private', claim.path), original)
    expect(
      (await timeline({ eligibility: 'include_inactive' })).items.map((row) => row.record.id)
    ).not.toContain(claim.metadata.id)
    await expect(
      timeline({ entity: entity.metadata.id, order: 'asc', offset: 1, snapshot: first.snapshot })
    ).rejects.toThrow('snapshot')
  } finally {
    await fixture.close()
  }
})

it('groups source notes and sourced claims by explicit entity associations, never prose co-mentions', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const entity = await fixture.page('Garden'),
      other = await fixture.page('Other garden')
    const saved = await fixture.store.savePage(
      {
        ...fixture.fence(),
        title: 'Garden meeting',
        type: 'meeting',
        fields: { occurred_at: '2026-03-08' },
        body: 'Mentions Other garden in prose.'
      },
      fixture.access
    )
    const source = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === saved.items![0]!.id
    )!
    const original = await fixture.remember(entity, 'The garden opens in spring.')
    const evidence = original.metadata.evidence
    const note = await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'create_relationship',
        ...fixture.fence(),
        input: {
          kind: 'relationship',
          from: source.metadata.id,
          to: entity.metadata.id,
          label: 'discusses',
          body: 'Discussed the garden opening.',
          evidence
        }
      }),
      fixture.access
    )
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'create_claim',
        ...fixture.fence(),
        input: {
          kind: 'claim',
          claim_kind: 'decision',
          assertion_origin: 'source',
          body: 'Open in spring.',
          entities: [entity.metadata.id],
          source_page: source.metadata.id,
          evidence
        }
      }),
      fixture.access
    )
    const input = { operation: 'timeline', group: 'source', entity: entity.metadata.id }
    expect(
      await fixture.store.query(knowledgeQuerySchema.parse(input), fixture.access)
    ).toMatchObject({
      total: 1,
      items: [
        {
          record: { id: source.metadata.id },
          date: '2026-03-08',
          summary: 'Discussed the garden opening.',
          claims: 1,
          noteRecord: note.items![0]!.id
        }
      ]
    })
    expect(
      await fixture.store.query(
        knowledgeQuerySchema.parse({ ...input, entity: other.metadata.id }),
        fixture.access
      )
    ).toMatchObject({ total: 0 })
    await expect(
      fixture.store.query(knowledgeQuerySchema.parse({ ...input, kind: 'meeting' }), fixture.access)
    ).rejects.toThrow('source timelines')
    const row = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === note.items![0]!.id
    )!
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        operation: 'withdraw',
        ...fixture.fence(),
        ...fixture.target(row),
        reason: 'Retracted note'
      }),
      fixture.access
    )
    const after = resultSchema.parse(
      await fixture.store.query(knowledgeQuerySchema.parse(input), fixture.access)
    )
    expect(after.items[0]!.summary).toBe('')
    expect(after.items[0]!.noteRecord).toBeUndefined()
  } finally {
    await fixture.close()
  }
})
