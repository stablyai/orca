import { describe, expect, it } from 'vitest'
import { sumChatResponseUsage } from '../../../usage/agent-window/chat-response-usage-ledger'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { CodexContextUsageTracker } from './codex-context-usage'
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
      1,
      'running'
    )
    recordCodexResponseUsage(
      'thread-new',
      update(1_000, { total: 1_000, input: 900, cached: 0 }),
      2,
      'running'
    )
    recordCodexResponseUsage(
      'thread-new',
      update(3_000, { total: 2_000, input: 1_900, cached: 1_500 }),
      3,
      'running'
    )
    // Seen first after a restart while no turn runs: a restatement, so only later requests count.
    recordCodexResponseUsage(
      'thread-old',
      update(50_000, { total: 9_000, input: 8_000, cached: 7_000 }),
      4,
      'idle'
    )
    recordCodexResponseUsage(
      'thread-old',
      update(60_000, { total: 10_000, input: 9_500, cached: 9_000 }),
      5,
      'running'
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

  it("counts a resumed thread's first live request, and marks the turn short when it can't tell", () => {
    const sink: StructuredAgentSessionEventSink = {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {}
    }
    const tracker = new CodexContextUsageTracker(sink)
    const resumed = (threadId: string, updateTurn: string, at: number) =>
      tracker.recordPrimary(threadId, {
        activeTurns: { current: () => 'turn-now', has: (_thread, id) => id === 'turn-now' },
        attributionFor: () => ({ turnScope: { kind: 'thread' } }),
        threadId,
        params: {
          turnId: updateTurn,
          ...update(50_000, { total: 9_000, input: 8_000, cached: 7_000 })
        },
        capturedAt: at
      })

    resumed('thread-live', 'turn-now', 10)
    expect(sumChatResponseUsage(['thread-live'], 0, 20)).toMatchObject({
      responses: 1,
      complete: true,
      cacheReadInputTokens: 7_000
    })
    // It names an earlier turn while another runs: this turn's sum is not known.
    resumed('thread-unclear', 'turn-before', 10)
    expect(sumChatResponseUsage(['thread-unclear'], 0, 20)).toMatchObject({
      responses: 0,
      complete: false
    })
    expect(sumChatResponseUsage(['thread-unclear'], 11, 20)).toMatchObject({ complete: true })
  })
})
