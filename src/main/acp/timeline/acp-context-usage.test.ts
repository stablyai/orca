import { restorableSessionSpend } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { latestStructuredAgentContextFacts } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { describe, expect, it } from 'vitest'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpContextTimeline } from './acp-context-usage'

describe('AcpContextTimeline live session spend tracking', () => {
  it('tracks running BYOK cost, request count across tool-loop usage_update steps, and prompt cache read/write tokens', () => {
    const timeline = new AcpContextTimeline()
    const join = { thread: 'session-1', turn: 'turn-1' }

    const step1 = timeline.usageUpdate(
      { used: 481_225, size: 1_000_000, cost: { amount: 9.89, currency: 'USD' } },
      1_000,
      join
    )
    expect(step1).toHaveLength(1)
    expect(step1[0].type).toBe('context.usage')
    if (step1[0].type === 'context.usage') {
      expect(step1[0].usage.sessionSpend).toMatchObject({
        costUsd: 9.89,
        currency: 'USD',
        requestCount: 1,
        billingKind: 'api_key',
        costUnavailable: false
      })
    }

    const step2 = timeline.usageUpdate(
      { used: 502_000, size: 1_000_000, cost: { amount: 12.45, currency: 'USD' } },
      2_000,
      join
    )
    expect(step2).toHaveLength(1)
    if (step2[0].type === 'context.usage') {
      expect(step2[0].usage.sessionSpend).toMatchObject({
        costUsd: 12.45,
        requestCount: 2,
        billingKind: 'api_key'
      })
    }

    const done = timeline.promptResult(
      {
        usage: {
          totalTokens: 520_000,
          inputTokens: 12_000,
          outputTokens: 13_571,
          cachedReadTokens: 0,
          cachedWriteTokens: 494_429
        }
      },
      3_000,
      OPENCODE_ACP_DIALECT,
      'session-1'
    )
    expect(done).toHaveLength(1)
    if (done[0].type === 'context.usage') {
      expect(done[0].usage.sessionSpend).toMatchObject({
        costUsd: 12.45,
        requestCount: 2,
        inputTokens: 12_000,
        outputTokens: 13_571,
        cacheReadTokens: 0,
        cacheWriteTokens: 494_429,
        billingKind: 'api_key'
      })
    }
  })

  it('distinguishes reported zero-cost updates from unavailable pricing', () => {
    const subTimeline = new AcpContextTimeline()
    const subEvents = subTimeline.usageUpdate(
      { used: 12_000, size: 200_000, cost: { amount: 0, currency: 'USD' } },
      1_000,
      { thread: 'session-sub', turn: 'turn-1' }
    )
    expect(subEvents[0].type).toBe('context.usage')
    if (subEvents[0].type === 'context.usage') {
      expect(subEvents[0].usage.sessionSpend).toMatchObject({
        costUsd: 0,
        requestCount: 1,
        billingKind: 'unknown',
        costUnavailable: false
      })
    }

    const unpricedTimeline = new AcpContextTimeline()
    const unpricedEvents = unpricedTimeline.usageUpdate({ used: 12_000, size: 200_000 }, 1_000, {
      thread: 'session-unpriced',
      turn: 'turn-1'
    })
    expect(unpricedEvents[0].type).toBe('context.usage')
    if (unpricedEvents[0].type === 'context.usage') {
      expect(unpricedEvents[0].usage.sessionSpend).toMatchObject({
        costUsd: null,
        requestCount: 1,
        billingKind: 'unknown',
        costUnavailable: true
      })
    }
  })

  it('retains request and cache totals through replay and the next prompt', () => {
    const timeline = new AcpContextTimeline()
    const response = {
      usage: { inputTokens: 10, outputTokens: 7, cachedReadTokens: 2, totalTokens: 19 }
    }
    const first = timeline.promptResult(response, 1, OPENCODE_ACP_DIALECT, 's')[0]
    if (first?.type !== 'context.usage') {
      throw new Error('Expected usage')
    }
    const resumed = new AcpContextTimeline()
    resumed.restoreSpend(first.usage.sessionSpend)
    resumed.beginLoad()
    resumed.history({ sessionUpdate: 'usage_update', size: 300, used: 15 }, undefined, 2, {
      thread: 's'
    })
    resumed.finishLoad()
    resumed.beginPrompt()
    const next = resumed.promptResult(response, 3, OPENCODE_ACP_DIALECT, 's')[0]
    expect(next).toMatchObject({
      type: 'context.usage',
      usage: { sessionSpend: { requestCount: 2, cacheReadTokens: 4 } }
    })
  })

  it('keeps usage measurements but withholds a partial total after a failed baseline read', () => {
    const timeline = new AcpContextTimeline()
    timeline.restoreSpend(null)
    const [event] = timeline.usageUpdate(
      { used: 5, size: 100, cost: { amount: 2, currency: 'USD' } },
      1,
      { thread: 's' }
    )
    expect(event).toMatchObject({ type: 'context.usage', usage: { window: { tokens: 100 } } })
    expect(event).not.toHaveProperty('usage.sessionSpend')
    const old = new AcpContextTimeline().usageUpdate({ used: 1, size: 100 }, 1, { thread: 's' })[0]
    if (event?.type !== 'context.usage' || old?.type !== 'context.usage') {
      throw new Error('Expected usage')
    }
    const facts = latestStructuredAgentContextFacts(
      [old, event].map(({ usage }, index) => ({
        sequence: index + 1,
        body: { kind: 'turn', turnId: String(index), state: 'running', contextUsage: usage }
      }))
    )
    expect(restorableSessionSpend(facts)).toBeNull()
    const resumed = new AcpContextTimeline()
    resumed.restoreSpend(restorableSessionSpend(facts))
    const [next] = resumed.usageUpdate({ used: 10, size: 100 }, 3, { thread: 's' })
    expect(next).toMatchObject({ usage: { sessionSpendGap: true, window: { tokens: 100 } } })
    expect(next).not.toHaveProperty('usage.sessionSpend')
  })

  it('does not substitute dollars for an invalid currency', () => {
    for (const currency of [' ', 'x'.repeat(100)]) {
      const timeline = new AcpContextTimeline()
      const events = timeline.usageUpdate(
        { used: 10, size: 20, cost: { amount: 3, currency } },
        1,
        { thread: 's' }
      )
      expect(events[0]).toMatchObject({
        usage: { sessionSpend: { costUsd: null, costUnavailable: true } }
      })
    }
  })

  it('clears stale USD cost on non-USD currency switch and resets per-prompt request counter on failure', () => {
    const timeline = new AcpContextTimeline()
    timeline.usageUpdate(
      { used: 10_000, size: 200_000, cost: { amount: 9.89, currency: 'USD' } },
      1_000,
      { thread: 'session-currency', turn: 'turn-1' }
    )
    const eurEvents = timeline.usageUpdate(
      { used: 14_000, size: 200_000, cost: { amount: 12.45, currency: 'EUR' } },
      2_000,
      { thread: 'session-currency', turn: 'turn-1' }
    )
    expect(eurEvents[0]?.type).toBe('context.usage')
    if (eurEvents[0]?.type === 'context.usage') {
      expect(eurEvents[0].usage.sessionSpend).toMatchObject({
        costUsd: null,
        currency: 'EUR',
        costUnavailable: true,
        requestCount: 2
      })
    }

    // Failed prompt ends turn via clearEmitted(); next prompt ends without usage_update and increments requestCount.
    timeline.clearEmitted()
    timeline.beginPrompt()
    const nextEvents = timeline.promptResult(
      {
        usage: {
          inputTokens: 4_000,
          outputTokens: 600,
          totalTokens: 4_600
        }
      },
      3_000,
      OPENCODE_ACP_DIALECT,
      'session-currency'
    )
    expect(nextEvents[0]?.type).toBe('context.usage')
    if (nextEvents[0]?.type === 'context.usage') {
      expect(nextEvents[0].usage.sessionSpend?.requestCount).toBe(3)
    }
  })
})
