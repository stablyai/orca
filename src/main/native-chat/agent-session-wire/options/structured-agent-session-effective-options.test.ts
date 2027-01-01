import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import { AgentSessionContextUsageDelivery } from '../publication/subscribers/agent-session-context-usage-delivery'
import {
  effectiveOptionsReportRevision,
  normalizeEffectiveModelId,
  noteStructuredAgentSessionAppliedOption,
  noteStructuredAgentSessionEffectiveOptions,
  noteStructuredAgentSessionRanEffectiveOptions,
  readStructuredAgentSessionInfoSummary
} from './structured-agent-session-effective-options'

function fakeChild(fence = 1): StructuredAgentSessionProviderChild {
  return { generation: 'gen-1', fence, phase: 'ready' }
}

describe('structured-agent-session-effective-options', () => {
  it('preserves model IDs up to 256 characters without truncating at 120', () => {
    const longModelId = `provider/${'a'.repeat(180)}`
    expect(longModelId.length).toBe(189)
    expect(normalizeEffectiveModelId(longModelId)).toBe(longModelId)

    const child = fakeChild()
    noteStructuredAgentSessionEffectiveOptions(child, { model: longModelId, effort: 'high' })
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toEqual({
      modelId: longModelId,
      reasoningEffort: 'high',
      contextUsage: null
    })
  })

  it('records provider-applied values from setOption instead of requested values and never clobbers newer reports', () => {
    const child = fakeChild()
    noteStructuredAgentSessionEffectiveOptions(child, { model: 'zcode/pro', effort: 'low' })
    const revBeforeApply = effectiveOptionsReportRevision(child)

    // Requested 'high', but ZCode snapshot applied 'medium'.
    noteStructuredAgentSessionAppliedOption(child, {
      key: 'effort',
      value: 'high',
      applied: { effort: 'medium' },
      expectedReportRevision: revBeforeApply
    })
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toMatchObject({
      modelId: 'zcode/pro',
      reasoningEffort: 'medium'
    })

    // Provider emits options-reported while an earlier setOption is still in flight.
    const revBeforeInFlight = effectiveOptionsReportRevision(child)
    noteStructuredAgentSessionEffectiveOptions(child, { model: 'zcode/ultra', effort: 'max' })
    noteStructuredAgentSessionAppliedOption(child, {
      key: 'effort',
      value: 'low',
      applied: undefined,
      expectedReportRevision: revBeforeInFlight
    })
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toMatchObject({
      modelId: 'zcode/ultra',
      reasoningEffort: 'max'
    })
  })

  it('updates live effective options on ran-options without overwriting fallbackModel or newer provider reports', () => {
    const child = fakeChild()
    noteStructuredAgentSessionEffectiveOptions(child, {
      model: 'gpt-5-codex',
      effort: 'medium',
      fallbackModel: 'gpt-5-mini'
    })
    const revAtStart = effectiveOptionsReportRevision(child)

    // Requested message model without execution proof must not erase active fallbackModel.
    noteStructuredAgentSessionRanEffectiveOptions(
      child,
      { model: 'gpt-5-codex', effort: 'high' },
      { expectedReportRevision: revAtStart, fromExecution: false }
    )
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toMatchObject({
      modelId: 'gpt-5-mini',
      reasoningEffort: 'high'
    })

    // Switching to a new model without an explicit effort clears stale effort from the previous model.
    noteStructuredAgentSessionRanEffectiveOptions(
      child,
      { model: 'gpt-5.3-codex' },
      { expectedReportRevision: revAtStart, fromExecution: true }
    )
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toMatchObject({
      modelId: 'gpt-5.3-codex',
      reasoningEffort: null
    })

    // A newer provider options-reported cannot be rolled back by a stale ran-options write.
    noteStructuredAgentSessionEffectiveOptions(child, { model: 'gpt-5.4-codex', effort: 'max' })
    noteStructuredAgentSessionRanEffectiveOptions(
      child,
      { model: 'gpt-5.3-codex', effort: 'low' },
      { expectedReportRevision: revAtStart, fromExecution: true }
    )
    expect(
      readStructuredAgentSessionInfoSummary({ record: null, child, contextFacts: null })
    ).toMatchObject({
      modelId: 'gpt-5.4-codex',
      reasoningEffort: 'max'
    })
  })
})

describe('AgentSessionContextUsageDelivery persisted revision races', () => {
  const SESSION = 'session-race-1'

  function makeDelivery() {
    return new AgentSessionContextUsageDelivery({
      subscribers: () => [],
      send: vi.fn(),
      now: () => 10_000
    })
  }

  it('ignores a stale read if a context clear commits while the read is in flight', () => {
    const delivery = makeDelivery()
    const beforeClear: AgentSessionContextUsage = {
      window: { tokens: 200_000, capturedAt: 1000 },
      used: {
        kind: 'report',
        model: 'claude-sonnet-4-6',
        usedTokens: 50_000,
        windowTokens: 200_000,
        percentage: 25,
        categories: [],
        capturedAt: 1000
      }
    }
    delivery.rememberPersisted(SESSION, beforeClear)
    const revBeforeRead = delivery.persistedRevision(SESSION)

    // /clear commits while an async optionsContext read is still in flight.
    delivery.observeJournalCommit(SESSION, [
      {
        body: {
          kind: 'status',
          text: 'Context cleared',
          contextClear: { operationId: 'op-clear-1', afterFence: 1, clearedAt: 2000 }
        }
      }
    ])
    expect(delivery.latestMerged(SESSION)).toBeNull()

    // Stale read completes and must NOT restore pre-clear usage.
    expect(delivery.rememberPersisted(SESSION, beforeClear, revBeforeRead)).toBe(false)
    expect(delivery.latestMerged(SESSION)).toBeNull()
  })

  it('ignores a stale read if a newer usage turn commits while the read is in flight', () => {
    const delivery = makeDelivery()
    const older: AgentSessionContextUsage = {
      used: { kind: 'percentage', percentage: 20, capturedAt: 1000 }
    }
    const newer: AgentSessionContextUsage = {
      used: { kind: 'percentage', percentage: 65, capturedAt: 3000 }
    }
    const revBeforeRead = delivery.persistedRevision(SESSION)

    // Newer turn commits while async read of older snapshot is in flight.
    delivery.observeJournalCommit(SESSION, [
      {
        body: {
          kind: 'turn',
          turnId: 'turn-2',
          userItemId: 'orca:send-2',
          state: 'completed',
          startedAt: 2500,
          completedAt: 3000,
          contextUsage: newer
        }
      }
    ])

    expect(delivery.rememberPersisted(SESSION, older, revBeforeRead)).toBe(false)
    expect(delivery.latestMerged(SESSION)).toEqual(newer)
  })
})
