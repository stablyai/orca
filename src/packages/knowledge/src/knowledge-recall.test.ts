import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'
import { knowledgeMemoryContextSchema } from '../../../shared/knowledge/knowledge-memory-context'
import { encodeKnowledgeRecord } from './knowledge-record-codec'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-07T12:00:00Z')
})
afterEach(() => vi.useRealTimers())

it('recalls only eligible owner-approved summaries and never inherits approval through correction or revoked scope', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    let page = await fixture.page('Garden')
    const approval = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'recall',
      ...fixture.target(page),
      set: {
        summary: 'APPROVED_SUMMARY',
        triggers: ['garden plan'],
        projects: ['proj_garden'],
        importance: 7
      }
    })
    const receipt = await fixture.store.mutate(approval, fixture.access)
    expect(await fixture.store.mutate(approval, fixture.access)).toEqual(receipt)
    await fixture.reopen()
    page = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === page.metadata.id
    )!
    expect(page.metadata.recall).toMatchObject({
      approved_by: 'owner-private',
      summary: 'APPROVED_SUMMARY'
    })
    const recall = async (message = 'The garden plan', projectKeys: string[] = []) =>
      knowledgeMemoryContextSchema.parse(
        await fixture.store.memoryContext(
          { at: Date.parse('2026-12-07T12:00:00Z'), includeIndex: false, message, projectKeys },
          fixture.access
        )
      ).recalls
    expect(await recall()).toEqual([
      { id: page.metadata.id, summary: 'APPROVED_SUMMARY', importance: 7 }
    ])
    expect(await recall('Garden state.')).toEqual([])
    expect(await recall('', ['proj_garden'])).toEqual([
      { id: page.metadata.id, summary: 'APPROVED_SUMMARY', importance: 7 }
    ])
    await expect(
      fixture.store.mutate(
        knowledgeMutationSchema.parse({
          ...fixture.fence(),
          operation: 'recall',
          ...fixture.target(page),
          clear: true
        }),
        { ...fixture.access, writesEnabled: false }
      )
    ).rejects.toThrow('writes are disabled')
    expect(
      await fixture.store.memoryContext(
        {
          at: Date.parse('2026-12-07T12:00:00Z'),
          includeIndex: false,
          message: 'garden plan',
          projectKeys: ['proj_garden']
        },
        {
          ...fixture.access,
          scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
        }
      )
    ).toMatchObject({ recalls: [] })
    const source = await fixture.remember(page, 'Plant in spring.')
    await expect(
      fixture.store.mutate(
        knowledgeMutationSchema.parse({
          ...fixture.fence(),
          operation: 'recall',
          ...fixture.target(source),
          set: { summary: 'SOURCE_MUST_NOT_RECALL' }
        }),
        fixture.access
      )
    ).rejects.toThrow('cannot be approved')
    const remembered = await fixture.store.remember(
      knowledgeRememberSchema.parse({
        attribution: 'Seeded owner',
        excerpt: 'I prefer autumn planting.',
        items: [
          {
            text: 'Prefer autumn planting.',
            kind: 'preference',
            origin: 'user_belief',
            subject: page.metadata.id
          }
        ]
      }),
      fixture.access
    )
    let belief = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === remembered.items![0]!.id
    )!
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'recall',
        ...fixture.target(belief),
        set: { summary: 'BELIEF_SUMMARY', triggers: ['planting'] }
      }),
      fixture.access
    )
    belief = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === belief.metadata.id
    )!
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'correct',
        ...fixture.target(belief),
        reason: 'The preference changed.',
        replacement: { kind: 'claim', body: 'Prefer spring planting.' }
      }),
      fixture.access
    )
    expect(await recall('planting')).toEqual([])
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'recall',
        ...fixture.target(page),
        clear: true
      }),
      fixture.access
    )
    expect(await recall()).toEqual([])
    page = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === page.metadata.id
    )!
    await writeFile(
      join(fixture.folder, 'private', page.path),
      encodeKnowledgeRecord(
        {
          ...page.metadata,
          recall: {
            summary: 'FORGED_SUMMARY',
            triggers: ['garden plan'],
            importance: 10,
            projects: [],
            approved_by: 'forged',
            approved_at: '2026-12-07T00:00:00Z'
          }
        },
        page.body
      )
    )
    expect(await recall()).toEqual([])
    expect(
      (await fixture.store.read(fixture.access)).diagnostics.some(
        (issue) => issue.code === 'invalid-recall'
      )
    ).toBe(true)
  } finally {
    await fixture.close()
  }
})
