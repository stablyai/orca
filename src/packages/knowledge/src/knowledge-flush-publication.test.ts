import { expect, it } from 'vitest'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'
import { knowledgeAutomaticFlushId, knowledgeSaveRequest } from './knowledge-publication-request'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'

it('replays host flush publications by scoped identity without permitting broader persistence', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const flush = {
      ...fixture.access,
      memoryFlush: { flushId: '123e4567-e89b-42d3-a456-426614174000' }
    }
    const { requestId: _id, ...fence } = fixture.fence()
    const input = { ...fence, title: 'Garden decision', type: 'project', body: 'Plant in spring.' }
    const prepared = knowledgeSaveRequest(input, flush)
    expect(prepared.requestId).toBe('9c0c34ed-b146-81ab-96b7-56d39afe7345')
    expect(
      knowledgeSaveRequest({ ...input, title: '  ＧＡＲＤＥＮ   decision  ' }, flush).requestId
    ).toBe('9c0c34ed-b146-81ab-96b7-56d39afe7345')
    expect(() => fixture.store.savePage(input, fixture.access)).toThrow('requires requestId')
    const receipt = await fixture.store.savePage(input, flush)
    expect(receipt.state).toBe('published')
    await fixture.reopen()
    expect(await fixture.store.savePage(input, flush)).toEqual(receipt)
    await expect(
      fixture.store.savePage({ ...input, body: 'Contradictory replacement.' }, flush)
    ).rejects.toThrow('different')
    const conversation = {
      ...flush,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '123e4567-e89b-42d3-a456-426614174001'
      }
    }
    const separate = await fixture.store.savePage(input, conversation)
    expect(separate.requestId).not.toBe(receipt.requestId)
    expect((await fixture.store.read(fixture.access)).current).toHaveLength(1)
    expect((await fixture.store.read(conversation)).current).toHaveLength(1)
    const remembered = knowledgeRememberSchema.parse({
      attribution: 'Seeded original conversation',
      excerpt: 'The garden opens in spring.',
      items: [{ text: 'The garden opens in spring.', kind: 'fact', origin: 'source' }]
    })
    const fact = await fixture.store.remember(remembered, flush)
    expect(await fixture.store.remember(remembered, flush)).toEqual(fact)
    const another = await fixture.store.remember(remembered, {
      ...flush,
      memoryFlush: { flushId: '123e4567-e89b-42d3-a456-426614174002' }
    })
    expect(another.requestId).not.toBe(fact.requestId)
    expect(another.impact).toMatchObject([{ state: 'duplicate' }])
    expect(() =>
      fixture.store.recover(
        {
          operation: 'resume',
          requestId: receipt.requestId,
          expectedVaultId: fence.expectedVaultId
        },
        flush
      )
    ).toThrow('only remember and save_page')
    await expect(
      fixture.store.savePage(
        { ...input, title: 'Readonly must not save' },
        { ...flush, writesEnabled: false }
      )
    ).rejects.toThrow('writes are disabled')
    expect((await fixture.store.read(fixture.access)).current).toHaveLength(2)
  } finally {
    await fixture.close()
  }
})

it('resumes an interrupted automatic source publication after reopening storage', async () => {
  const fixture = await knowledgeLifecycleFixture()
  const source = {
    sessionId: 'source-session',
    contextKey: 'source-context',
    promptItemId: 'source-prompt'
  }
  const access = () => ({
    ...fixture.access,
    memoryFlush: { flushId: knowledgeAutomaticFlushId(source) }
  })
  try {
    expect(access().memoryFlush.flushId).toBe('ce1f68ab-70d0-84a2-917d-986b01ac5455')
    const { requestId: _id, ...fence } = fixture.fence()
    const input = { ...fence, title: 'Source garden', type: 'project', body: 'Plant in spring.' }
    const prepared = knowledgeSaveRequest(input, access())
    await expect(
      fixture.store.savePage(input, {
        ...access(),
        assertCurrent: () => {
          if (fixture.journal.mutation(prepared.requestId)?.receipt.state === 'pending') {
            throw new Error('Source process stopped after durable acceptance')
          }
        }
      })
    ).rejects.toThrow('Source process stopped after durable acceptance')
    expect(fixture.journal.mutation(prepared.requestId)?.receipt.state).toBe('pending')
    await fixture.reopen()
    const resumed = await fixture.store.savePage(input, access())
    expect(resumed.requestId).toBe(prepared.requestId)
    expect(resumed.state).toBe('published')
    expect(resumed.git.state).toBe('committed')
    expect(await fixture.store.savePage(input, access())).toEqual(resumed)
    expect((await fixture.store.read(fixture.access)).current).toHaveLength(1)
    expect(knowledgeAutomaticFlushId({ ...source, contextKey: 'after-compaction' })).not.toBe(
      access().memoryFlush.flushId
    )
    expect(knowledgeAutomaticFlushId({ ...source, promptItemId: 'next-source-prompt' })).not.toBe(
      access().memoryFlush.flushId
    )
  } finally {
    await fixture.close()
  }
})
