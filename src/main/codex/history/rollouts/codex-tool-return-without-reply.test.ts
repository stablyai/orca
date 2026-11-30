import { expect, it } from 'vitest'
import { codexToolReturnWithoutReply } from './codex-tool-return-without-reply'

const row = (timestamp: string, type: string, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp, type, payload })
const call = (at: string, id: string) =>
  row(at, 'response_item', { type: 'custom_tool_call', call_id: id, name: 'exec' })
const output = (at: string, id: string) =>
  row(at, 'response_item', { type: 'custom_tool_call_output', call_id: id, output: [] })
const reasoning = (at: string) => row(at, 'response_item', { type: 'reasoning', summary: [] })
const tokens = (at: string) => row(at, 'event_msg', { type: 'token_count', info: {} })
const rollout = (...lines: string[]) => `${lines.join('\n')}\n`

// The shape a stuck stream left in real rollouts: the tool's output, its token count, then nothing.
const STALLED = [
  '{"timestamp":"2026-11-28T12:56:20.0',
  reasoning('2026-11-28T12:56:20.034Z'),
  call('2026-11-28T12:56:22.525Z', 'call_a'),
  row('2026-11-28T12:56:26.221Z', 'event_msg', { type: 'item_completed', item: {} }),
  output('2026-11-28T12:56:26.229Z', 'call_a'),
  tokens('2026-11-28T12:56:26.229Z')
]

it('finds the tool return a stuck stream left last, and nothing once the model wrote after it', () => {
  expect(codexToolReturnWithoutReply(rollout(...STALLED))).toBe(
    Date.parse('2026-11-28T12:56:26.229Z')
  )
  // A reply item after the output: the model answered.
  expect(codexToolReturnWithoutReply(rollout(...STALLED, reasoning('2026-11-28T12:57:00Z')))).toBe(
    null
  )
  // A new call the model made after it, still running: tool time, not a stall.
  expect(
    codexToolReturnWithoutReply(rollout(...STALLED, call('2026-11-28T12:57:00Z', 'call_b')))
  ).toBe(null)
  // The turn ended.
  expect(
    codexToolReturnWithoutReply(
      rollout(...STALLED, row('2026-11-28T12:57:00Z', 'event_msg', { type: 'task_complete' }))
    )
  ).toBe(null)
  // A row still being written proves nothing.
  expect(codexToolReturnWithoutReply(`${rollout(...STALLED)}{"timestamp":"2026`)).toBe(null)
})

it('waits for every parallel call to return before calling it a stall', () => {
  const parallel = [
    reasoning('2026-11-28T12:00:00Z'),
    call('2026-11-28T12:00:01Z', 'call_a'),
    call('2026-11-28T12:00:01Z', 'call_b'),
    output('2026-11-28T12:00:02Z', 'call_a')
  ]
  expect(codexToolReturnWithoutReply(rollout(...parallel))).toBe(null)
  expect(
    codexToolReturnWithoutReply(rollout(...parallel, output('2026-11-28T12:00:09Z', 'call_b')))
  ).toBe(Date.parse('2026-11-28T12:00:09Z'))
})

it('keeps an earlier call open across a model message, and counts a call with no output row as returned', () => {
  // Call A (no hooks) runs on; the model comments, calls B, and B returns: A is still running.
  const commentary = row('2026-11-28T12:00:03Z', 'response_item', {
    type: 'message',
    role: 'assistant'
  })
  expect(
    codexToolReturnWithoutReply(
      rollout(
        call('2026-11-28T12:00:01Z', 'call_a'),
        commentary,
        call('2026-11-28T12:00:04Z', 'call_b'),
        output('2026-11-28T12:00:05Z', 'call_b')
      )
    )
  ).toBe(null)
  // A web search is one finished item, with no output row of its own.
  expect(
    codexToolReturnWithoutReply(
      rollout(
        reasoning('2026-11-28T12:00:00Z'),
        row('2026-11-28T12:00:02Z', 'response_item', {
          type: 'web_search_call',
          status: 'completed'
        })
      )
    )
  ).toBe(Date.parse('2026-11-28T12:00:02Z'))
})
