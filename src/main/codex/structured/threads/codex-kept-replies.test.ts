import { expect, it } from 'vitest'
import type { RestoredHelperReplies } from '../../history/journal-views/codex-history-helper-import'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { seedKeptReplies, seedKeptTurn } from './codex-kept-turn-seeding'
import { chat, SESSION, THREAD, turn } from './codex-thread-catch-up-contract-test-fixture'

it('keeps omitted helper replies when a shortened replay resumes live', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const threadId = 'child'
  const turnId = 'turn-1'
  const message = (text: string, i: number) => ({ type: 'agentMessage', id: `reply-${i}`, text })
  for (const { answers, next } of [
    { answers: ['A', 'B', 'C', 'D', 'E', 'F'] },
    { answers: ['C', 'F'], next: 'G' },
    { answers: ['A'], next: 'H' }
  ]) {
    const items = answers.map(message)
    const status = 'inProgress'
    let restored: RestoredHelperReplies | undefined
    await c.open([{ ...turn(1), items, status, completedAt: null }], {
      threadId,
      liveTurns: true,
      helper: {
        linkage: () => ({ agentId: threadId, producerKind: 'agent' }),
        turnScope: () => ({ kind: 'thread' }),
        onReplyOrder: (order) => {
          restored = order
        }
      }
    })
    if (next) {
      const translator = createCodexJournalTranslator({
        sink: c.deferred.sink,
        sessionId: SESSION,
        primaryThreadId: () => THREAD
      })
      const snapshot = { threadId, turnId, status, items }
      seedKeptTurn(translator, snapshot)
      if (restored) {
        await seedKeptReplies(translator, snapshot, restored)
      }
      for (const item of [...items, message(next, items.length)]) {
        translator.handle({
          type: 'notification',
          method: 'item/completed',
          sessionId: SESSION,
          threadId,
          params: { turnId, item }
        })
      }
      translator.flush()
      await c.deferred.drained()
      translator.dispose()
    }
    await c.reopen()
  }
  expect(await c.texts()).toEqual([
    'assistant:A',
    'assistant:B',
    'assistant:C',
    'assistant:D',
    'assistant:E',
    'assistant:F',
    'assistant:G',
    'assistant:H'
  ])
})
