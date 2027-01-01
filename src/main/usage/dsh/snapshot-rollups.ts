import { buildScopedUsageSessionRow } from '../rollups/scoped-recent-session-rows'
import { highestUsageKey, highestUsageProjectLabel } from '../rollups/highest-usage-key'
import type {
  DshUsageBreakdownKind,
  DshUsageBreakdownRow,
  DshUsageDailyPoint,
  DshUsageRange,
  DshUsageScope,
  DshUsageSessionRow,
  DshUsageSummary
} from '#shared/agent-usage/analytics/dsh-usage-types'
import type { DshUsageDailyAggregate, DshUsageSession } from './types'

type TokenTotals = Pick<
  DshUsageDailyPoint,
  | 'estimatedCostUsd'
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'outputTokens'
  | 'cacheCreationTokens'
  | 'totalTokens'
>

function emptyTotals(): TokenTotals {
  return {
    estimatedCostUsd: null,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0
  }
}

function addTotals(target: TokenTotals, row: DshUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.cacheCreationTokens += row.cacheCreationTokens
  target.totalTokens += row.totalTokens
}

export function buildDshUsageSummary(
  scope: DshUsageScope,
  range: DshUsageRange,
  filteredDaily: DshUsageDailyAggregate[],
  filteredSessions: DshUsageSession[]
): DshUsageSummary {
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
    hasAnyDshData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildDshUsageDailyPoints(
  filteredDaily: DshUsageDailyAggregate[]
): DshUsageDailyPoint[] {
  const byDay = new Map<string, DshUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildDshUsageBreakdownRows(
  kind: DshUsageBreakdownKind,
  filteredDaily: DshUsageDailyAggregate[]
): DshUsageBreakdownRow[] {
  const rows = new Map<string, DshUsageBreakdownRow>()
  const sessionsByKey = new Map<string, Set<string>>()
  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? { key, label, sessions: 0, events: 0, ...emptyTotals() }
    const sessions = sessionsByKey.get(key) ?? new Set<string>()
    for (const id of daily.sessionIds) {
      sessions.add(id)
    }
    sessionsByKey.set(key, sessions)
    existing.sessions = sessions.size
    existing.events += daily.eventCount
    addTotals(existing, daily)
    rows.set(key, existing)
  }

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}

export function buildDshRecentSessions(
  scope: DshUsageScope,
  sessions: DshUsageSession[],
  limit: number
): DshUsageSessionRow[] {
  return sessions.slice(0, limit).map((session) => {
    const { reasoningOutputTokens: _unused, ...row } = buildScopedUsageSessionRow(session, scope)
    const cacheCreationTokens = session.locationBreakdown.reduce(
      (sum, location) =>
        scope === 'all' || location.worktreeId !== null ? sum + location.cacheCreationTokens : sum,
      0
    )
    return { ...row, cacheCreationTokens, estimatedCostUsd: null }
  })
}
