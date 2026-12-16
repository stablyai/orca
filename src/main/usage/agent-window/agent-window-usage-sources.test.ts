import { describe, expect, it } from 'vitest'
import { sumAntigravityTranscriptUsage } from './antigravity-transcript-usage'
import { recordChatResponseUsage, sumChatResponseUsage } from './chat-response-usage-ledger'

const step = (createdAt: string, tokens: Record<string, number> | null) =>
  JSON.stringify({
    step_index: 0,
    source: 'MODEL',
    type: tokens ? 'PLANNER_RESPONSE' : 'GENERIC',
    status: 'DONE',
    created_at: createdAt,
    ...(tokens ? { model: 'model-a', ...tokens } : {})
  })

describe('Antigravity transcript usage', () => {
  it('sums the model steps in the window, counting a step stamped in its first second', () => {
    const transcript = [
      step('2026-06-01T10:00:00Z', {
        input_tokens: 9_000,
        cache_read_tokens: 0,
        output_tokens: 10
      }),
      step('2026-06-01T10:05:00Z', null),
      step('2026-06-01T10:05:01Z', {
        input_tokens: 2_000,
        cache_read_tokens: 7_000,
        output_tokens: 20
      }),
      'not json',
      step('2026-06-01T10:06:00Z', { input_tokens: 1_000, cache_read_tokens: 9_000 }),
      step('2026-06-01T11:00:00Z', { input_tokens: 5_000, cache_read_tokens: 0, output_tokens: 5 })
    ].join('\n')
    // The run started 400 ms into 10:05:01, after the step agy stamped with that second.
    const from = Date.parse('2026-06-01T10:05:01.400Z')
    const to = Date.parse('2026-06-01T10:30:00Z')
    expect(sumAntigravityTranscriptUsage(transcript, from, to)).toEqual({
      steps: 2,
      inputTokens: 3_000,
      cacheReadTokens: 16_000,
      outputTokens: 20,
      model: 'model-a'
    })
  })
})

describe('chat response usage ledger', () => {
  it('sums only the given sessions inside the window', () => {
    const usage = (input: number, read: number, write: number) => ({
      inputTokens: input,
      cacheReadInputTokens: read,
      cacheCreationInputTokens: write,
      outputTokens: 1
    })
    recordChatResponseUsage('session-a', 1_000, usage(100, 900, 50))
    recordChatResponseUsage('session-a', 2_000, usage(10, 990, 0))
    recordChatResponseUsage('session-b', 2_000, usage(7, 7, 7))
    recordChatResponseUsage('session-a', 9_000, usage(5, 5, 5))
    expect(sumChatResponseUsage(['session-a', 'session-a'], 1_000, 2_000)).toEqual({
      responses: 2,
      inputTokens: 110,
      cacheReadInputTokens: 1_890,
      cacheCreationInputTokens: 50,
      outputTokens: 2
    })
    expect(sumChatResponseUsage(['session-c'], 0, 10_000).responses).toBe(0)
  })
})
