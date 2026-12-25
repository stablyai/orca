import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { chat, SESSION, THREAD, turn } from './codex-thread-catch-up-contract-test-fixture'
import { settleKeptCodexHelperTurns } from './codex-kept-turn-ordinals'

const job = { type: 'commandExecution', id: 'run', command: 'build', status: 'completed' }

it('preserves an untagged helper result until another turn reuses the call ID', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const translator = createCodexJournalTranslator({
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    sink: c.deferred.sink
  })
  const item = { ...job, exitCode: 0 }
  translator.handle({
    type: 'notification',
    sessionId: SESSION,
    threadId: 'child',
    method: 'item/completed',
    params: { item: { ...item, aggregatedOutput: 'new' } }
  })
  for (const [turnId, aggregatedOutput, head, revision] of [
    ['first', 'stale', 'new', 1],
    ['second', 'next', 'next', 2]
  ] as const) {
    settleKeptCodexHelperTurns(translator, SESSION, THREAD, [
      { threadId: 'child', turnId, status: 'completed', items: [{ ...item, aggregatedOutput }] }
    ])
    await c.deferred.drained()
    const [row] = await readTestJournalItems(c.journal)
    expect(row).toMatchObject({ revision, body: { output: { head } } })
  }
})

it('keeps the full helper output while accepting the final exit code', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  for (const item of [
    { aggregatedOutput: 'x'.repeat(80_000) },
    { aggregatedOutput: 'short', exitCode: 1 }
  ]) {
    await c.open([{ ...turn(1), items: [{ ...job, ...item }] }], {
      threadId: 'child',
      helper: {
        linkage: () => ({ agentId: 'child', producerKind: 'agent' }),
        turnScope: () => ({ kind: 'thread' })
      }
    })
    await c.reopen()
  }
  const [row] = await readTestJournalItems(c.journal)
  expect(row?.body).toMatchObject({ state: 'failed', exitCode: 1, output: { byteLength: 80_000 } })
})
