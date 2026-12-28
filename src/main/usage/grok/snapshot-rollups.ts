import { highestUsageKey, highestUsageProjectLabel } from '../rollups/highest-usage-key'
import { countScopedBreakdownSessions } from '../rollups/scoped-breakdown-session-counts'
import type {
  GrokUsageBreakdownKind,
  GrokUsageBreakdownRow,
  GrokUsageDailyPoint,
  GrokUsageRange,
  GrokUsageScope,
  GrokUsageTokenTotals,
  GrokUsageSummary
} from '#shared/agent-usage/analytics/grok-usage-types'
import type { GrokUsageDailyAggregate, GrokUsageSession } from './types'

function emptyTotals(): GrokUsageTokenTotals {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
}

function addTotals(target: GrokUsageTokenTotals, row: GrokUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.cacheCreationTokens += row.cacheCreationTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildGrokUsageSummary(
  scope: GrokUsageScope,
  range: GrokUsageRange,
  filteredDaily: GrokUsageDailyAggregate[],
  filteredSessions: GrokUsageSession[]
): GrokUsageSummary {
  const totals = emptyTotals()
  let events = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()
  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    const model = row.model ?? 'Unknown model'
    byModel.set(model, (byModel.get(model) ?? 0) + row.totalTokens)
    byProject.set(row.projectKey, (byProject.get(row.projectKey) ?? 0) + row.totalTokens)
  }
  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    ...totals,
    topModel: highestUsageKey(byModel),
    topProject: highestUsageProjectLabel(byProject, filteredDaily),
    hasAnyGrokData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildGrokUsageDailyPoints(
  filteredDaily: GrokUsageDailyAggregate[]
): GrokUsageDailyPoint[] {
  const byDay = new Map<string, GrokUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildGrokUsageBreakdownRows(
  kind: GrokUsageBreakdownKind,
  scope: GrokUsageScope,
  filteredDaily: GrokUsageDailyAggregate[],
  filteredSessions: GrokUsageSession[]
): GrokUsageBreakdownRow[] {
  const rows = new Map<string, GrokUsageBreakdownRow>()
  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? { key, label, sessions: 0, events: 0, ...emptyTotals() }
    existing.events += daily.eventCount
    addTotals(existing, daily)
    rows.set(key, existing)
  }

  countScopedBreakdownSessions(rows, kind, scope, filteredSessions)

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}
