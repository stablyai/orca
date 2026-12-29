import { expect, it } from 'vitest'
import { ClaudeTokenSpend } from '../claude/context-usage/claude-token-spend'
import { CodexTokenSpend } from '../codex/structured/journal/codex-token-spend'

const usage = (input: number, cached: number, output: number) => ({
  input_tokens: input,
  cache_read_input_tokens: cached,
  output_tokens: output
})
const stream = (event: unknown, parent: string | null = null) => ({
  type: 'stream_event',
  parent_tool_use_id: parent,
  event
})

it('counts a Claude response once however many frames repeat its usage', () => {
  const spend = new ClaudeTokenSpend()
  const block = {
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg_1', usage: usage(10, 1000, 1) }
  }
  const added = [
    stream({ type: 'message_start', message: { id: 'msg_1', usage: usage(10, 1000, 1) } }),
    block,
    // A subagent streams at the same time; its closing usage must not land on msg_1.
    stream({ type: 'message_start', message: { id: 'msg_2', usage: usage(5, 0, 1) } }, 'tool_1'),
    block,
    stream({ type: 'message_delta', usage: { output_tokens: 200 } }),
    stream({ type: 'message_delta', usage: { output_tokens: 50 } }, 'tool_1')
  ].map((frame) => spend.observe(frame)?.tokens ?? 0)
  expect(added).toEqual([1011, 0, 6, 0, 199, 49])
})

it('counts a later Claude response that reuses an ID, and a slow one behind many others', () => {
  const spend = new ClaudeTokenSpend()
  const start = (id: string, parent: string | null = null) =>
    spend.observe(
      stream({ type: 'message_start', message: { id, usage: usage(10, 0, 1) } }, parent)
    )?.tokens
  const finish = (output: number, parent: string | null = null) => {
    const added = spend.observe(
      stream({ type: 'message_delta', usage: { output_tokens: output } }, parent)
    )?.tokens
    spend.observe(stream({ type: 'message_stop' }, parent))
    return added
  }
  expect(start('slow', 'tool_1')).toBe(11)
  for (let turn = 0; turn < 100; turn++) {
    expect([start('reused'), finish(20)]).toEqual([11, 19])
  }
  expect(finish(50, 'tool_1')).toBe(49)
})

it('reads the session total from a Claude result', () => {
  const model = (inputTokens: number, outputTokens: number) => ({
    inputTokens,
    outputTokens,
    cacheReadInputTokens: 1000,
    cacheCreationInputTokens: 0
  })
  const result = { type: 'result', modelUsage: { opus: model(10, 200), haiku: model(5, 1) } }
  expect(new ClaudeTokenSpend().observe(result)).toEqual({ tokens: 0, sessionTotal: 2216 })
})

it('counts only new Codex use on a resumed thread', () => {
  const spend = new CodexTokenSpend()
  const frame = (threadId: string, total: number, last: number) => ({
    threadId,
    tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } }
  })
  expect(spend.observe('main', frame('main', 900_000, 40_000), false)).toBeNull()
  expect(spend.observe('main', frame('main', 941_000, 41_000), true)).toEqual({
    tokens: 41_000,
    from: { stream: 'main', position: 941_000 }
  })
  expect(spend.observe('main', frame('main', 941_000, 41_000), true)).toBeNull()
  expect(spend.observe('child', frame('child', 7000, 7000), true)?.tokens).toBe(7000)
})
