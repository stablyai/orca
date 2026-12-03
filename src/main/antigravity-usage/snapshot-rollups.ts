import { highestUsageKey } from '../usage/rollups/highest-usage-key'
import type {
  AntigravityUsageBreakdownKind,
  AntigravityUsageBreakdownRow,
  AntigravityUsageDailyPoint,
  AntigravityUsageRange,
  AntigravityUsageScope,
  AntigravityUsageSessionRow,
  AntigravityUsageSummary
} from '../../shared/agent-usage/analytics/antigravity-usage-types'
import { estimateAntigravityCostUsd } from './antigravity-model-pricing'
import type { AntigravityUsageDailyAggregate, AntigravityUsageSession } from './types'

type TokenTotals = Pick<
  AntigravityUsageDailyPoint,
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'cacheWriteInputTokens'
  | 'outputTokens'
  | 'reasoningOutputTokens'
  | 'totalTokens'
>

function emptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
}

function addTotals(target: TokenTotals, row: AntigravityUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.cacheWriteInputTokens += row.cacheWriteInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildAntigravityUsageSummary(
  scope: AntigravityUsageScope,
  range: AntigravityUsageRange,
  filteredDaily: AntigravityUsageDailyAggregate[],
  filteredSessions: AntigravityUsageSession[]
): AntigravityUsageSummary {
  const totals = emptyTotals()
  let events = 0
  let estimatedCostUsd = 0
  let hasPricedModels = false
  let hasUnpricedModels = false
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()

  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    const modelLabel = row.model ?? 'Unknown model'
    byModel.set(modelLabel, (byModel.get(modelLabel) ?? 0) + row.totalTokens)
    byProject.set(row.projectLabel, (byProject.get(row.projectLabel) ?? 0) + row.totalTokens)

    const cost = estimateAntigravityCostUsd(row.model, row)
    if (cost === null) {
      if (row.totalTokens > 0) {
        hasUnpricedModels = true
      }
    } else {
      hasPricedModels = true
      estimatedCostUsd += cost
    }
  }

  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    ...totals,
    estimatedCostUsd: hasPricedModels ? estimatedCostUsd : null,
    hasUnpricedModels,
    topModel: highestUsageKey(byModel),
    topProject: highestUsageKey(byProject),
    hasAnyAntigravityData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildAntigravityUsageDailyPoints(
  filteredDaily: AntigravityUsageDailyAggregate[]
): AntigravityUsageDailyPoint[] {
  const byDay = new Map<string, AntigravityUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildAntigravityUsageBreakdownRows(
  kind: AntigravityUsageBreakdownKind,
  scope: AntigravityUsageScope,
  filteredDaily: AntigravityUsageDailyAggregate[],
  filteredSessions: AntigravityUsageSession[]
): AntigravityUsageBreakdownRow[] {
  const rows = new Map<string, AntigravityUsageBreakdownRow>()

  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? {
      key,
      label,
      sessions: 0,
      events: 0,
      ...emptyTotals(),
      estimatedCostUsd: null
    }
    existing.events += daily.eventCount
    addTotals(existing, daily)
    const rowCost = estimateAntigravityCostUsd(daily.model, daily)
    if (rowCost !== null) {
      existing.estimatedCostUsd = (existing.estimatedCostUsd ?? 0) + rowCost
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

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}

export function buildAntigravityUsageRecentSessions(
  filteredSessions: AntigravityUsageSession[],
  limit = 10
): AntigravityUsageSessionRow[] {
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
    cacheWriteInputTokens: session.cacheWriteInputTokens,
    outputTokens: session.totalOutputTokens,
    reasoningOutputTokens: session.totalReasoningOutputTokens,
    totalTokens: session.totalTokens
  }))
}
