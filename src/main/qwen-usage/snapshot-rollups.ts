import { highestUsageKey } from '../usage/rollups/highest-usage-key'
import type {
  QwenUsageBreakdownKind,
  QwenUsageBreakdownRow,
  QwenUsageDailyPoint,
  QwenUsageRange,
  QwenUsageScope,
  QwenUsageSessionRow,
  QwenUsageSummary
} from '../../shared/agent-usage/analytics/qwen-usage-types'
import { estimateCostUsd } from './qwen-usage-cost-estimate'
import type { QwenUsageDailyAggregate, QwenUsageSession } from './types'

type TokenTotals = Pick<
  QwenUsageDailyPoint,
  'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningOutputTokens' | 'totalTokens'
>

function emptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
}

function addTotals(target: TokenTotals, row: QwenUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildQwenUsageSummary(
  scope: QwenUsageScope,
  range: QwenUsageRange,
  filteredDaily: QwenUsageDailyAggregate[],
  filteredSessions: QwenUsageSession[]
): QwenUsageSummary {
  const totals = emptyTotals()
  let events = 0
  let estimatedCostUsd = 0
  let hasAnyBillableCost = false
  let hasUnpricedModels = false
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()
  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    const model = row.model ?? 'Unknown model'
    byModel.set(model, (byModel.get(model) ?? 0) + row.totalTokens)
    byProject.set(row.projectLabel, (byProject.get(row.projectLabel) ?? 0) + row.totalTokens)
    // Price each daily model aggregate at International list rates (≤32K base for tiered SKUs).
    const cost = estimateCostUsd(row.model, row)
    if (cost !== null) {
      hasAnyBillableCost = true
      estimatedCostUsd += cost
    } else if (row.model !== null) {
      hasUnpricedModels = true
    }
  }
  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    ...totals,
    estimatedCostUsd: hasAnyBillableCost ? estimatedCostUsd : null,
    hasUnpricedModels,
    topModel: highestUsageKey(byModel),
    topProject: highestUsageKey(byProject),
    hasAnyQwenData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildQwenUsageDailyPoints(
  filteredDaily: QwenUsageDailyAggregate[]
): QwenUsageDailyPoint[] {
  const byDay = new Map<string, QwenUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildQwenUsageBreakdownRows(
  kind: QwenUsageBreakdownKind,
  scope: QwenUsageScope,
  filteredDaily: QwenUsageDailyAggregate[],
  filteredSessions: QwenUsageSession[]
): QwenUsageBreakdownRow[] {
  const rows = new Map<string, QwenUsageBreakdownRow>()
  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? {
      key,
      label,
      sessions: 0,
      events: 0,
      estimatedCostUsd: null,
      ...emptyTotals()
    }
    existing.events += daily.eventCount
    addTotals(existing, daily)
    rows.set(key, existing)
  }

  for (const session of filteredSessions) {
    const keys =
      kind === 'model'
        ? session.locationModelBreakdown
            .filter((entry) => scope === 'all' || entry.worktreeId !== null)
            .map((entry) => entry.modelKey)
        : session.locationBreakdown
            .filter((entry) => scope === 'all' || entry.worktreeId !== null)
            .map((entry) => entry.locationKey)
    for (const key of new Set(keys)) {
      const row = rows.get(key)
      if (row) {
        row.sessions++
      }
    }
  }

  // Project breakdown stays null: list prices are keyed by model, not project path.
  for (const row of rows.values()) {
    row.estimatedCostUsd = kind === 'model' ? estimateCostUsd(row.key, row) : null
  }

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}

export function buildQwenUsageRecentSessions(
  filteredSessions: QwenUsageSession[],
  limit = 10
): QwenUsageSessionRow[] {
  return filteredSessions.slice(0, limit).map((session) => ({
    sessionId: session.sessionId,
    lastActiveAt: session.lastTimestamp,
    durationMinutes: Math.max(
      0,
      Math.round(
        (new Date(session.lastTimestamp).getTime() - new Date(session.firstTimestamp).getTime()) /
          60_000
      )
    ),
    projectLabel: session.primaryProjectLabel,
    model: session.primaryModel,
    events: session.eventCount,
    inputTokens: session.totalInputTokens,
    cachedInputTokens: session.totalCachedInputTokens,
    outputTokens: session.totalOutputTokens,
    reasoningOutputTokens: session.totalReasoningOutputTokens,
    totalTokens: session.totalTokens
  }))
}
