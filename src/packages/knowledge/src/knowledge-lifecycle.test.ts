import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { knowledgeMutationSchema } from '../../../shared/knowledge/knowledge-mutation'
import { knowledgeRecoverySchema } from '../../../shared/knowledge/knowledge-recovery'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-07T12:00:00Z')
})
afterEach(() => vi.useRealTimers())

it('retains original correction bytes and excludes withdrawn records after restoring old Markdown and restarting', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Community garden')
    const original = await fixture.remember(page, 'Plant in spring.')
    const correction = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'correct',
      ...fixture.target(original),
      reason: 'The planting date changed.',
      replacement: { kind: 'claim', body: 'Plant in autumn.' }
    })
    const receipt = await fixture.store.mutate(correction, fixture.access)
    expect(await fixture.store.mutate(correction, fixture.access)).toEqual(receipt)
    expect(receipt.state).toBe('published')
    const catalog = await fixture.store.read(fixture.access)
    const replaced = catalog.records.find((record) => record.metadata.id === original.metadata.id)!
    const replacement = catalog.current.find(
      (record) => record.metadata.supersedes === original.metadata.id
    )!
    expect([replaced.metadata.revision, replacement.metadata.revision]).toEqual([2, 1])
    expect(replaced.body).toBe('Plant in spring.')
    expect(replacement.body).toBe('Plant in autumn.')
    expect(replaced.metadata.superseded_by).toBe(replacement.metadata.id)
    const bytes = await fixture.store.recover(
      knowledgeRecoverySchema.parse({
        operation: 'mutation',
        requestId: correction.requestId,
        recordId: original.metadata.id,
        view: 'before'
      }),
      fixture.access
    )
    expect(bytes).toMatchObject({
      bytesBase64: Buffer.from(original.raw).toString('base64'),
      nextOffset: null
    })
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'withdraw',
        ...fixture.target(replaced),
        reason: 'Retire the original assertion.'
      }),
      fixture.access
    )
    await writeFile(join(fixture.folder, 'private', original.path), original.raw)
    await fixture.reopen()
    expect(
      (await fixture.store.read(fixture.access)).current.some(
        (record) => record.metadata.id === original.metadata.id
      )
    ).toBe(false)
    expect(fixture.journal.guards(fixture.access.scope).get(original.metadata.id)).toBe('withdrawn')
    await expect(
      fixture.store.recover(
        knowledgeRecoverySchema.parse({ operation: 'mutation', requestId: correction.requestId }),
        {
          ...fixture.access,
          scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
        }
      )
    ).rejects.toThrow('unavailable in this partition')
  } finally {
    await fixture.close()
  }
})

it('only undoes the specific supersession and cannot lift a correction or withdrawal guard', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Community garden')
    const original = await fixture.remember(page, 'Plant in spring.')
    const by = await fixture.remember(page, 'Plant in autumn.')
    const input = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'supersede',
      targets: [fixture.target(original)],
      by: fixture.target(by),
      reason: 'Consolidate the planting decision.'
    })
    await fixture.store.mutate(input, fixture.access)
    let changed = (await fixture.store.read(fixture.access)).records.find(
      (record) => record.metadata.id === original.metadata.id
    )!
    expect(fixture.journal.guards(fixture.access.scope).get(original.metadata.id)).toBe(
      'superseded'
    )
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'supersede',
        targets: [fixture.target(changed)],
        by: fixture.target(by),
        reason: 'Keep both independently supported decisions.',
        undo: true,
        undoOfRequestId: input.requestId
      }),
      fixture.access
    )
    expect(fixture.journal.guards(fixture.access.scope).has(original.metadata.id)).toBe(false)
    changed = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === original.metadata.id
    )!
    expect(changed.body).toBe('Plant in spring.')
    const second = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'supersede',
      targets: [fixture.target(changed)],
      by: fixture.target(by),
      reason: 'A later consolidation.'
    })
    await fixture.store.mutate(second, fixture.access)
    changed = (await fixture.store.read(fixture.access)).records.find(
      (record) => record.metadata.id === original.metadata.id
    )!
    await expect(
      fixture.store.mutate(
        knowledgeMutationSchema.parse({
          ...fixture.fence(),
          operation: 'supersede',
          targets: [fixture.target(changed)],
          by: fixture.target(by),
          reason: 'Try the wrong undo.',
          undo: true,
          undoOfRequestId: input.requestId
        }),
        fixture.access
      )
    ).rejects.toThrow('not superseded by the selected operation')
    const source = fixture.journal.mutation(second.requestId)!
    expect(() =>
      fixture.journal.accept(
        {
          ...source.plan,
          requestId: fixture.fence().requestId,
          operation: 'save_page',
          guards: [{ id: original.metadata.id, state: 'restored' }]
        },
        '2026-12-07T12:00:00.000Z'
      )
    ).toThrow('Only a published, scoped supersede undo')
  } finally {
    await fixture.close()
  }
})

it('undoes merge additions by identity while preserving later survivor edits and untouched references', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const absorbed = await fixture.page('Old garden', { status: 'active' }, ['project:old'])
    const survivor = await fixture.page('Current garden', { status: 'paused' }, ['project:current'])
    const claim = await fixture.remember(absorbed, 'Plant after approval.')
    const merge = knowledgeMutationSchema.parse({
      ...fixture.fence(),
      operation: 'merge',
      absorbed: fixture.target(absorbed),
      survivor: fixture.target(survivor),
      body: 'Combined explanation.',
      reason: 'Both pages describe one initiative.'
    })
    const receipt = await fixture.store.mutate(merge, fixture.access)
    expect(receipt.impact).toMatchObject({ conflicts: ['status'] })
    let catalog = await fixture.store.read(fixture.access)
    let current = catalog.current.find((record) => record.metadata.id === survivor.metadata.id)!
    const retired = catalog.records.find((record) => record.metadata.id === absorbed.metadata.id)!
    expect(current.metadata.aliases).toEqual(['project:current', 'Old garden', 'project:old'])
    expect(
      await fixture.store.query(
        { operation: 'lookup', query: absorbed.metadata.id },
        fixture.access
      )
    ).toMatchObject({ state: 'found', records: [{ id: survivor.metadata.id }] })
    expect(
      await fixture.store.query(
        { operation: 'record', id: claim.metadata.id, offset: 0, maxChars: 12000 },
        fixture.access
      )
    ).toMatchObject({ record: { metadata: { entities: [survivor.metadata.id] } } })
    expect(
      catalog.current.find((record) => record.metadata.id === claim.metadata.id)!.metadata.entities
    ).toEqual([absorbed.metadata.id])
    await fixture.store.savePage(
      {
        ...fixture.fence(),
        ...fixture.target(current),
        title: 'Current garden',
        body: 'Later final outcome.',
        aliases: [...current.metadata.aliases!, 'project:later'],
        fields: { status: 'completed', local: 'Later note' }
      },
      fixture.access
    )
    catalog = await fixture.store.read(fixture.access)
    current = catalog.current.find((record) => record.metadata.id === survivor.metadata.id)!
    await fixture.store.mutate(
      knowledgeMutationSchema.parse({
        ...fixture.fence(),
        operation: 'merge',
        absorbed: fixture.target(retired),
        survivor: fixture.target(current),
        reason: 'The initiatives are separate.',
        undo: true,
        undoOfRequestId: merge.requestId
      }),
      fixture.access
    )
    catalog = await fixture.store.read(fixture.access)
    current = catalog.current.find((record) => record.metadata.id === survivor.metadata.id)!
    expect(current.body).toBe('Later final outcome.')
    expect(current.metadata.aliases).toEqual(['project:current', 'project:later'])
    expect(current.metadata.fields).toEqual({ status: 'completed', local: 'Later note' })
    expect(
      catalog.current.find((record) => record.metadata.id === absorbed.metadata.id)!.body
    ).toBe('## State\nOld garden state.')
    expect(
      catalog.current.find((record) => record.metadata.id === claim.metadata.id)!.metadata.entities
    ).toEqual([absorbed.metadata.id])
  } finally {
    await fixture.close()
  }
})
