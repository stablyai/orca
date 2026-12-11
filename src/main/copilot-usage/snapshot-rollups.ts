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

/** Integer micro-USD so the summary and model breakdown sum identically in any order. */
function estimateCostMicros(row: CopilotUsageDailyAggregate): number | null {
  const cost = estimateCostUsd(row.model, row)
  return cost === null ? null : Math.round(cost * 1_000_000)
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
  let estimatedCostMicros = 0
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
    const costMicros = estimateCostMicros(row)
    if (costMicros !== null) {
      hasAnyBillableCost = true
      estimatedCostMicros += costMicros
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
    estimatedCostUsd: hasAnyBillableCost ? estimatedCostMicros / 1_000_000 : null,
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
  const costMicrosByKey = new Map<string, number>()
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
    // Price each daily row like the summary does so model costs always sum to the summary.
    const costMicros = kind === 'model' ? estimateCostMicros(daily) : null
    if (costMicros !== null) {
      costMicrosByKey.set(key, (costMicrosByKey.get(key) ?? 0) + costMicros)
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

  for (const [key, costMicros] of costMicrosByKey) {
    const row = rows.get(key)
    if (row) {
      row.estimatedCostUsd = costMicros / 1_000_000
    }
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
