import { priceDailyUsage, type DailyUsagePrice } from '../usage/rollups/daily-usage-price'
import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import { countSessionOnce } from '../usage/rollups/scoped-breakdown-session-counts'
import type {
  CodexUsageBreakdownKind,
  CodexUsageBreakdownRow,
  CodexUsageDailyPoint,
  CodexUsageRange,
  CodexUsageScope,
  CodexUsageSummary
} from '#shared/agent-usage/analytics/codex-usage-types'
import type { CodexUsageDailyAggregate, CodexUsagePersistedState } from './types'
import { withoutFastLabel } from './codex-model-pricing'
import { estimateCostUsd } from './codex-usage-cost-estimate'
import {
  getFilteredDaily,
  getFilteredSessions,
  getScopedSessionModels
} from './codex-usage-scope-filters'

export function priceCodexDailyRows(
  rows: readonly CodexUsageDailyAggregate[],
  visit?: (row: CodexUsageDailyAggregate) => void
): DailyUsagePrice {
  return priceDailyUsage(rows, estimateCostUsd, visit)
}

export function buildSummary(
  state: CodexUsagePersistedState,
  scope: CodexUsageScope,
  range: CodexUsageRange
): CodexUsageSummary {
  const filteredDaily = getFilteredDaily(state, scope, range)
  const filteredSessions = getFilteredSessions(state, scope, range)

  let inputTokens = 0
  let cachedInputTokens = 0
  let outputTokens = 0
  let reasoningOutputTokens = 0
  let totalTokens = 0
  let events = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()

  const price = priceCodexDailyRows(filteredDaily, (row) => {
    inputTokens += row.inputTokens
    cachedInputTokens += row.cachedInputTokens
    outputTokens += row.outputTokens
    reasoningOutputTokens += row.reasoningOutputTokens
    totalTokens += row.totalTokens
    events += row.eventCount
    const modelKey = withoutFastLabel(row.model ?? 'Unknown model')
    byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + row.totalTokens)
    byProject.set(row.projectKey, (byProject.get(row.projectKey) ?? 0) + row.totalTokens)
  })

  const topModel = highestUsageKey(byModel)
  const topProject = highestUsageProjectLabel(byProject, filteredDaily)

  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
    ...price,
    topModel,
    topProject,
    hasAnyCodexData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildDaily(
  state: CodexUsagePersistedState,
  scope: CodexUsageScope,
  range: CodexUsageRange
): CodexUsageDailyPoint[] {
  const byDay = new Map<string, CodexUsageDailyPoint>()
  for (const row of getFilteredDaily(state, scope, range)) {
    const existing = byDay.get(row.day) ?? {
      day: row.day,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0
    }
    existing.inputTokens += row.inputTokens
    existing.cachedInputTokens += row.cachedInputTokens
    existing.outputTokens += row.outputTokens
    existing.reasoningOutputTokens += row.reasoningOutputTokens
    existing.totalTokens += row.totalTokens
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildBreakdown(
  state: CodexUsagePersistedState,
  scope: CodexUsageScope,
  range: CodexUsageRange,
  kind: CodexUsageBreakdownKind
): CodexUsageBreakdownRow[] {
  const rows = new Map<string, CodexUsageBreakdownRow>()
  const filteredDaily = getFilteredDaily(state, scope, range)
  if (filteredDaily.length === 0) {
    return []
  }
  const filteredSessions = getFilteredSessions(state, scope, range)

  for (const daily of filteredDaily) {
    const key = kind === 'model' ? withoutFastLabel(daily.model ?? 'unknown') : daily.projectKey
    const label =
      kind === 'model' ? withoutFastLabel(daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? {
      key,
      label,
      sessions: 0,
      events: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: null,
      hasInferredPricing: false
    }
    existing.events += daily.eventCount
    existing.inputTokens += daily.inputTokens
    existing.cachedInputTokens += daily.cachedInputTokens
    existing.outputTokens += daily.outputTokens
    existing.reasoningOutputTokens += daily.reasoningOutputTokens
    existing.totalTokens += daily.totalTokens
    existing.hasInferredPricing ||= daily.hasInferredPricing
    // Fast and standard turns share a row, so price them before they are summed.
    const cost = kind === 'model' ? estimateCostUsd(daily.model, daily) : null
    if (cost !== null) {
      existing.estimatedCostUsd = (existing.estimatedCostUsd ?? 0) + cost
    }
    rows.set(key, existing)
  }

  for (const session of filteredSessions) {
    if (kind === 'model') {
      const models = getScopedSessionModels(session, scope)
      countSessionOnce(rows, models, (model) => withoutFastLabel(model.modelKey))
      continue
    }
    const matchingLocations = session.locationBreakdown.filter(
      (entry) => scope === 'all' || entry.worktreeId !== null
    )
    countSessionOnce(rows, matchingLocations, (location) => location.locationKey)
  }

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}
