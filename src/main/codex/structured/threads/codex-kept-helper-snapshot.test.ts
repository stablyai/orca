import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { chat, SESSION, THREAD } from './codex-thread-catch-up-contract-test-fixture'
import { settleKeptCodexHelperTurns } from './codex-kept-turn-ordinals'

it('preserves a queued helper result until another turn reuses the call ID', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const translator = createCodexJournalTranslator({
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    sink: c.deferred.sink
  })
  const item = {
    type: 'commandExecution',
    id: 'job',
    command: 'build',
    status: 'completed',
    exitCode: 0
  }
  const snapshot = (turnId: string, aggregatedOutput: string) =>
    settleKeptCodexHelperTurns(translator, SESSION, THREAD, [
      { threadId: 'child', turnId, status: 'completed', items: [{ ...item, aggregatedOutput }] }
    ])
  const saved = async () => {
    await c.deferred.drained()
    const rows = await readTestJournalItems(c.journal)
    return rows.flatMap(({ body, revision }) =>
      body.kind === 'tool-call' ? [[body.output?.head, revision]] : []
    )
  }
  translator.handle({
    type: 'notification',
    sessionId: SESSION,
    threadId: 'child',
    method: 'item/completed',
    params: { turnId: 'first', item: { ...item, aggregatedOutput: 'new' } }
  })
  snapshot('first', 'stale')
  expect(await saved()).toEqual([['new', 1]])
  snapshot('second', 'next')
  expect(await saved()).toEqual([['next', 2]])
})
