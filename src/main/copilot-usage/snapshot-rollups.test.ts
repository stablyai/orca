import { describe, expect, it } from 'vitest'
import type { CopilotUsageDailyAggregate, CopilotUsageSession } from './types'
import { buildCopilotUsageBreakdownRows, buildCopilotUsageSummary } from './snapshot-rollups'

function daily(
  overrides: Partial<CopilotUsageDailyAggregate> & Pick<CopilotUsageDailyAggregate, 'day'>
): CopilotUsageDailyAggregate {
  return {
    day: overrides.day,
    model: overrides.model ?? null,
    projectKey: overrides.projectKey ?? 'proj',
    projectLabel: overrides.projectLabel ?? 'Project',
    worktreeId: overrides.worktreeId ?? null,
    repoId: overrides.repoId ?? null,
    inputTokens: overrides.inputTokens ?? 0,
    cachedInputTokens: overrides.cachedInputTokens ?? 0,
    outputTokens: overrides.outputTokens ?? 0,
    reasoningOutputTokens: overrides.reasoningOutputTokens ?? 0,
    totalTokens:
      overrides.totalTokens ?? (overrides.inputTokens ?? 0) + (overrides.outputTokens ?? 0),
    eventCount: overrides.eventCount ?? 1,
    cacheWriteTokens: overrides.cacheWriteTokens ?? 0,
    longContextInputTokens: overrides.longContextInputTokens ?? 0,
    longContextCachedInputTokens: overrides.longContextCachedInputTokens ?? 0,
    longContextCacheWriteTokens: overrides.longContextCacheWriteTokens ?? 0,
    longContextOutputTokens: overrides.longContextOutputTokens ?? 0
  }
}

const noSessions: CopilotUsageSession[] = []

describe('copilot snapshot rollups', () => {
  it('prices known models in the summary rollup', () => {
    const summary = buildCopilotUsageSummary(
      'all',
      '30d',
      [
        daily({
          day: '2026-05-01',
          model: 'gpt-6-luna',
          inputTokens: 1_000_000,
          outputTokens: 0,
          totalTokens: 1_000_000
        })
      ],
      noSessions
    )
    expect(summary.estimatedCostUsd).not.toBeNull()
    expect(summary.hasUnpricedModels).toBe(false)
  })

  it('flags hasUnpricedModels when tokens have no model or price', () => {
    const missingModel = buildCopilotUsageSummary(
      'all',
      '30d',
      [
        daily({
          day: '2026-05-01',
          model: null,
          inputTokens: 100,
          outputTokens: 10,
          totalTokens: 110
        })
      ],
      noSessions
    )
    expect(missingModel.estimatedCostUsd).toBeNull()
    expect(missingModel.hasUnpricedModels).toBe(true)
  })

  it('flags hasUnpricedModels when an unknown model appears', () => {
    const summary = buildCopilotUsageSummary(
      'all',
      '30d',
      [
        daily({
          day: '2026-05-01',
          model: 'unknown-copilot-only',
          inputTokens: 100,
          outputTokens: 10,
          totalTokens: 110
        })
      ],
      noSessions
    )
    expect(summary.estimatedCostUsd).toBeNull()
    expect(summary.hasUnpricedModels).toBe(true)
  })

  it('attaches per-model estimatedCostUsd on model breakdown rows', () => {
    const rows = buildCopilotUsageBreakdownRows(
      'model',
      'all',
      [
        daily({
          day: '2026-05-01',
          model: 'gpt-6-luna',
          inputTokens: 1_000_000,
          totalTokens: 1_000_000
        })
      ],
      []
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.estimatedCostUsd).toBeCloseTo(0.1, 5)
  })
})
