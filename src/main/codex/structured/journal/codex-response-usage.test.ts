import { describe, expect, it } from 'vitest'
import { sumChatResponseUsage } from '../../../usage/agent-window/chat-response-usage-ledger'
import { recordCodexResponseUsage } from './codex-response-usage'

const update = (spent: number, last: { total: number; input: number; cached: number }) => ({
  tokenUsage: {
    total: { totalTokens: spent },
    last: {
      totalTokens: last.total,
      inputTokens: last.input,
      cachedInputTokens: last.cached,
      outputTokens: last.total - last.input
    }
  }
})

describe('Codex per-request usage', () => {
  it('counts each new request once, and not a resumed thread restating its last one', () => {
    // A new thread's first request: its spend is that request.
    recordCodexResponseUsage(
      'thread-new',
      update(1_000, { total: 1_000, input: 900, cached: 0 }),
      1
    )
    recordCodexResponseUsage(
      'thread-new',
      update(1_000, { total: 1_000, input: 900, cached: 0 }),
      2
    )
    recordCodexResponseUsage(
      'thread-new',
      update(3_000, { total: 2_000, input: 1_900, cached: 1_500 }),
      3
    )
    // Seen first after a restart with earlier spend: a restatement, so only later requests count.
    recordCodexResponseUsage(
      'thread-old',
      update(50_000, { total: 9_000, input: 8_000, cached: 7_000 }),
      4
    )
    recordCodexResponseUsage(
      'thread-old',
      update(60_000, { total: 10_000, input: 9_500, cached: 9_000 }),
      5
    )

    expect(sumChatResponseUsage(['thread-new'], 0, 10)).toMatchObject({
      responses: 2,
      inputTokens: 2_800,
      cacheReadInputTokens: 1_500
    })
    expect(sumChatResponseUsage(['thread-old'], 0, 10)).toMatchObject({
      responses: 1,
      inputTokens: 9_500,
      cacheReadInputTokens: 9_000
    })
  })
})
