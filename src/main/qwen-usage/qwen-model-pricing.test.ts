import { describe, expect, it } from 'vitest'
import { normalizeModelForPricing } from './qwen-model-pricing'
import { estimateCostUsd } from './qwen-usage-cost-estimate'
import { buildQwenUsageBreakdownRows, buildQwenUsageSummary } from './snapshot-rollups'
import type { QwenUsageDailyAggregate, QwenUsageSession } from './types'

describe('normalizeModelForPricing', () => {
  it('maps flash snapshots and hyphen aliases onto priced keys', () => {
    expect(normalizeModelForPricing('qwen3-coder-flash')).toBe('qwen3-coder-flash')
    expect(normalizeModelForPricing('qwen3-coder-flash-2025-07-28')).toBe('qwen3-coder-flash')
    expect(normalizeModelForPricing('qwen3-5-plus')).toBe('qwen3.5-plus')
    expect(normalizeModelForPricing('qwen3-7-max')).toBe('qwen3.7-max')
    expect(normalizeModelForPricing('qwen3-coder')).toBe('qwen3-coder-plus')
  })

  it('returns null for empty, unknown, and retired turbo ids', () => {
    expect(normalizeModelForPricing(null)).toBeNull()
    expect(normalizeModelForPricing('')).toBeNull()
    expect(normalizeModelForPricing('qwen3')).toBeNull()
    expect(normalizeModelForPricing('qwen-turbo')).toBeNull()
    expect(normalizeModelForPricing('totally-unknown-model')).toBeNull()
  })
})

describe('estimateCostUsd', () => {
  it('prices coder-flash at the International ≤32K list rates with cache discount', () => {
    // 900k non-cached input @ $0.3 + 100k cached @ $0.06 + 200k output @ $1.5
    // = 0.27 + 0.006 + 0.3 = 0.576
    const cost = estimateCostUsd('qwen3-coder-flash-2025-07-28', {
      inputTokens: 1_000_000,
      cachedInputTokens: 100_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 0
    })
    expect(cost).toBeCloseTo(0.576, 6)
  })

  it('returns null for unknown models', () => {
    expect(
      estimateCostUsd('mystery-model', {
        inputTokens: 1_000,
        cachedInputTokens: 0,
        outputTokens: 1_000,
        reasoningOutputTokens: 0
      })
    ).toBeNull()
  })

  it('splits qwen-plus output into non-thinking and thinking rates when reasoning is mixed', () => {
    // 1M input @ $0.4 = $0.4
    // 700k non-reasoning output @ $1.2 = $0.84
    // 300k reasoning output @ $4.0 = $1.2
    // total = $2.44 (must NOT bill all 1M output at $4.0 = $4.4)
    const cost = estimateCostUsd('qwen-plus', {
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      outputTokens: 1_000_000,
      reasoningOutputTokens: 300_000
    })
    expect(cost).toBeCloseTo(2.44, 6)
  })
})

describe('normalizeModelForPricing ambiguous aliases', () => {
  it('leaves bare qwen3-plus unpriced rather than guessing a plus generation', () => {
    expect(normalizeModelForPricing('qwen3-plus')).toBeNull()
    expect(normalizeModelForPricing('qwen3-plus-2025-01-01')).toBeNull()
  })
})

function emptySession(overrides: Partial<QwenUsageSession> = {}): QwenUsageSession {
  return {
    sessionId: 'sess',
    firstTimestamp: '2025-06-15T10:00:00.000Z',
    lastTimestamp: '2025-06-15T11:00:00.000Z',
    primaryModel: null,
    hasMixedModels: false,
    primaryProjectLabel: 'proj',
    hasMixedLocations: false,
    primaryWorktreeId: null,
    primaryRepoId: null,
    eventCount: 1,
    totalInputTokens: 0,
    totalCachedInputTokens: 0,
    totalOutputTokens: 0,
    totalReasoningOutputTokens: 0,
    totalTokens: 0,
    locationBreakdown: [],
    modelBreakdown: [],
    locationModelBreakdown: [],
    ...overrides
  }
}

function dailyRow(
  overrides: Partial<QwenUsageDailyAggregate> & Pick<QwenUsageDailyAggregate, 'model'>
): QwenUsageDailyAggregate {
  // Spread overrides last so callers can replace defaults without duplicate-key warnings.
  return {
    day: '2025-06-15',
    projectKey: 'proj',
    projectLabel: 'proj',
    repoId: null,
    worktreeId: null,
    eventCount: 1,
    inputTokens: 1_000_000,
    cachedInputTokens: 0,
    outputTokens: 1_000_000,
    reasoningOutputTokens: 0,
    totalTokens: 2_000_000,
    ...overrides
  }
}

describe('qwen usage cost rollups', () => {
  it('produces a non-null summary cost for a known model and prices model rows', () => {
    const daily = [dailyRow({ model: 'qwen3-coder-flash' })]
    const summary = buildQwenUsageSummary('all', 'all', daily, [emptySession()])
    // 1M input @ $0.3 + 1M output @ $1.5 = $1.8
    expect(summary.estimatedCostUsd).toBeCloseTo(1.8, 6)
    expect(summary.hasUnpricedModels).toBe(false)

    const models = buildQwenUsageBreakdownRows('model', 'all', daily, [emptySession()])
    expect(models[0]?.estimatedCostUsd).toBeCloseTo(1.8, 6)

    const projects = buildQwenUsageBreakdownRows('project', 'all', daily, [emptySession()])
    expect(projects[0]?.estimatedCostUsd).toBeNull()
  })

  it('sets hasUnpricedModels when priced usage is mixed with null-model rows', () => {
    const daily = [
      dailyRow({
        model: 'qwen3-coder-flash',
        inputTokens: 1_000_000,
        outputTokens: 0,
        totalTokens: 1_000_000
      }),
      dailyRow({
        model: null,
        inputTokens: 500_000,
        outputTokens: 0,
        totalTokens: 500_000,
        projectKey: 'other',
        projectLabel: 'other'
      })
    ]
    const summary = buildQwenUsageSummary('all', 'all', daily, [emptySession()])
    expect(summary.estimatedCostUsd).toBeCloseTo(0.3, 6)
    expect(summary.hasUnpricedModels).toBe(true)
  })

  it('sets hasUnpricedModels when an unknown model appears alongside priced usage', () => {
    const daily = [
      dailyRow({
        model: 'qwen3-coder-plus',
        inputTokens: 1_000_000,
        outputTokens: 0,
        totalTokens: 1_000_000
      }),
      dailyRow({
        model: 'custom-finetune',
        inputTokens: 500_000,
        outputTokens: 0,
        totalTokens: 500_000,
        projectKey: 'other',
        projectLabel: 'other'
      })
    ]
    const summary = buildQwenUsageSummary('all', 'all', daily, [emptySession()])
    // Plus ≤32K: 1M input @ $1 = $1; unknown contributes nothing.
    expect(summary.estimatedCostUsd).toBeCloseTo(1, 6)
    expect(summary.hasUnpricedModels).toBe(true)
  })
})
