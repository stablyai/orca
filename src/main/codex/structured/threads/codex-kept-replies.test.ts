import { expect, it } from 'vitest'
import { chat, turn } from './codex-thread-catch-up-contract-test-fixture'

it('retains skipped helper replies across shorter replays with renumbered messages', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  for (const answers of [
    ['A', 'B', 'C', 'D', 'E', 'F'],
    ['C', 'F'],
    ['D', 'F']
  ]) {
    const items = answers.map((text, i) => ({ type: 'agentMessage', id: `reply-${i}`, text }))
    await c.open([{ ...turn(1), items }], {
      threadId: 'child',
      helper: {
        linkage: () => ({ agentId: 'child', producerKind: 'agent' }),
        turnScope: () => ({ kind: 'thread' })
      }
    })
    await c.reopen()
  }
  expect(await c.texts()).toEqual([
    'assistant:A',
    'assistant:B',
    'assistant:C',
    'assistant:D',
    'assistant:E',
    'assistant:F'
  ])
})
