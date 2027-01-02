import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { chat, turn } from './codex-thread-catch-up-contract-test-fixture'

it('keeps unrelated helper results when a later turn reuses a command ID', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const command = (id: string, aggregatedOutput: string) => ({
    type: 'commandExecution',
    id,
    command: id,
    status: 'completed',
    exitCode: 0,
    durationMs: aggregatedOutput === 'first' ? 157 : 476,
    aggregatedOutput
  })
  const turns = [
    { ...turn(1), items: [command('build', 'first'), command('test', 'passed')] },
    { ...turn(2), items: [command('build', 'last')] }
  ]
  for (let pass = 0; pass < 2; pass++) {
    await c.open(turns, {
      threadId: 'child',
      helper: {
        linkage: (id) => ({
          agentId: 'child',
          producerKind: 'agent',
          attempt: id === 'turn-2' ? 2 : 1
        }),
        turnScope: () => ({ kind: 'thread' })
      }
    })
    await c.reopen()
  }
  const rows = await readTestJournalItems(c.journal)
  const results = rows.map(({ body, revision, attempt }) => {
    return body.kind === 'tool-call' && [body.output?.head, revision, attempt]
  })
  expect(results).toEqual([
    ['last', 1, 2],
    ['passed', 1, 1]
  ])
})
