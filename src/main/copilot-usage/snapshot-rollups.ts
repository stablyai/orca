import { highestUsageKey } from '../usage/rollups/highest-usage-key'
import type {
  CopilotUsageBreakdownKind,
  CopilotUsageBreakdownRow,
  CopilotUsageDailyPoint,
  CopilotUsageRange,
  CopilotUsageScope,
  CopilotUsageSessionRow,
  CopilotUsageSummary
} from '../../shared/agent-usage/analytics/copilot-usage-types'
import { estimateCostUsd } from './copilot-usage-cost-estimate'
import type { CopilotUsageDailyAggregate, CopilotUsageSession } from './types'

type TokenTotals = Pick<
  CopilotUsageDailyPoint,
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

function addTotals(target: TokenTotals, row: CopilotUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildCopilotUsageSummary(
  scope: CopilotUsageScope,
  range: CopilotUsageRange,
  filteredDaily: CopilotUsageDailyAggregate[],
  filteredSessions: CopilotUsageSession[]
): CopilotUsageSummary {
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
    const cost = estimateCostUsd(row.model, row)
    if (cost !== null) {
      hasAnyBillableCost = true
      estimatedCostUsd += cost
    } else if (row.totalTokens > 0) {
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
    hasAnyCopilotData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildCopilotUsageDailyPoints(
  filteredDaily: CopilotUsageDailyAggregate[]
): CopilotUsageDailyPoint[] {
  const byDay = new Map<string, CopilotUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildCopilotUsageBreakdownRows(
  kind: CopilotUsageBreakdownKind,
  scope: CopilotUsageScope,
  filteredDaily: CopilotUsageDailyAggregate[],
  filteredSessions: CopilotUsageSession[]
): CopilotUsageBreakdownRow[] {
  const rows = new Map<string, CopilotUsageBreakdownRow>()
  // Pricing-only metric splits stay off the renderer breakdown row shape.
  const billableByKey = new Map<
    string,
    {
      cacheWriteTokens: number
      longContextInputTokens: number
      longContextCachedInputTokens: number
      longContextCacheWriteTokens: number
      longContextOutputTokens: number
    }
  >()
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
    if (kind === 'model') {
      const billable = billableByKey.get(key) ?? {
        cacheWriteTokens: 0,
        longContextInputTokens: 0,
        longContextCachedInputTokens: 0,
        longContextCacheWriteTokens: 0,
        longContextOutputTokens: 0
      }
      billable.cacheWriteTokens += daily.cacheWriteTokens
      billable.longContextInputTokens += daily.longContextInputTokens
      billable.longContextCachedInputTokens += daily.longContextCachedInputTokens
      billable.longContextCacheWriteTokens += daily.longContextCacheWriteTokens
      billable.longContextOutputTokens += daily.longContextOutputTokens
      billableByKey.set(key, billable)
    }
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

  for (const row of rows.values()) {
    const billable = billableByKey.get(row.key)
    row.estimatedCostUsd =
      kind === 'model'
        ? estimateCostUsd(row.key === 'unknown' ? null : row.key, {
            inputTokens: row.inputTokens,
            cachedInputTokens: row.cachedInputTokens,
            cacheWriteTokens: billable?.cacheWriteTokens ?? 0,
            outputTokens: row.outputTokens,
            longContextInputTokens: billable?.longContextInputTokens ?? 0,
            longContextCachedInputTokens: billable?.longContextCachedInputTokens ?? 0,
            longContextCacheWriteTokens: billable?.longContextCacheWriteTokens ?? 0,
            longContextOutputTokens: billable?.longContextOutputTokens ?? 0
          })
        : null
  }

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}

export function buildCopilotUsageRecentSessions(
  filteredSessions: CopilotUsageSession[],
  limit = 10
): CopilotUsageSessionRow[] {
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
