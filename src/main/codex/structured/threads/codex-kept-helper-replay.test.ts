import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { chat, turn } from './codex-thread-catch-up-contract-test-fixture'

it('keeps unrelated helper results when a later turn reuses a command ID', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const command = (id: string, aggregatedOutput: string) => ({
    type: 'commandExecution',
    id,
    command: id,
    status: 'completed',
    exitCode: 0,
    aggregatedOutput
  })
  for (let pass = 0; pass < 2; pass++) {
    await c.open(
      [
        { ...turn(1), items: [command('build', 'first'), command('test', 'passed')] },
        { ...turn(2), items: [command('build', 'last')] }
      ],
      {
        threadId: 'child',
        helper: {
          linkage: () => ({ agentId: 'child', producerKind: 'agent' }),
          turnScope: () => ({ kind: 'thread' })
        }
      }
    )
    await c.reopen()
  }
  const rows = await readTestJournalItems(c.journal)
  expect(
    rows.map(({ body, revision }) => body.kind === 'tool-call' && [body.output?.head, revision])
  ).toEqual([
    ['last', 1],
    ['passed', 1]
  ])
})
