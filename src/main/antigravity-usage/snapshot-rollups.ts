import type {
  AntigravityUsageBreakdownKind,
  AntigravityUsageBreakdownRow,
  AntigravityUsageDailyPoint,
  AntigravityUsageRange,
  AntigravityUsageScope,
  AntigravityUsageSummary
} from '#shared/agent-usage/analytics/antigravity-usage-types'
import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import { countScopedBreakdownSessions } from '../usage/rollups/scoped-breakdown-session-counts'
import type { AntigravityUsageDailyAggregate, AntigravityUsageSession } from './types'

type TokenTotals = Pick<
  AntigravityUsageDailyPoint,
  'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'totalTokens'
>

function emptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 0
  }
}

function addTotals(target: TokenTotals, row: AntigravityUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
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
    const existing = rows.get(key) ?? { key, label, sessions: 0, events: 0, ...emptyTotals() }
    existing.events += daily.eventCount
    addTotals(existing, daily)
    rows.set(key, existing)
  }

  countScopedBreakdownSessions(rows, kind, scope, filteredSessions)

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}
