import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import { countScopedBreakdownSessions } from '../usage/rollups/scoped-breakdown-session-counts'
import type {
  OmpUsageBreakdownKind,
  OmpUsageBreakdownRow,
  OmpUsageDailyPoint,
  OmpUsageRange,
  OmpUsageScope,
  OmpUsageSummary
} from '../../shared/agent-usage/analytics/omp-usage-types'
import { addOmpCost } from './omp-usage-cost'
import type { OmpUsageDailyAggregate, OmpUsageSession } from './types'

type TokenTotals = Pick<
  OmpUsageDailyPoint,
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

function addTotals(target: TokenTotals, row: OmpUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildOmpUsageSummary(
  scope: OmpUsageScope,
  range: OmpUsageRange,
  filteredDaily: OmpUsageDailyAggregate[],
  filteredSessions: OmpUsageSession[]
): OmpUsageSummary {
  const totals = emptyTotals()
  let events = 0
  let estimatedCostUsd: number | null = null
  let unpricedEvents = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()
  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    estimatedCostUsd = addOmpCost(estimatedCostUsd, row.estimatedCostUsd)
    unpricedEvents += row.unpricedEventCount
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
    estimatedCostUsd,
    unpricedEvents,
    topModel: highestUsageKey(byModel),
    topProject: highestUsageProjectLabel(byProject, filteredDaily),
    hasAnyOmpData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildOmpUsageDailyPoints(
  filteredDaily: OmpUsageDailyAggregate[]
): OmpUsageDailyPoint[] {
  const byDay = new Map<string, OmpUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildOmpUsageBreakdownRows(
  kind: OmpUsageBreakdownKind,
  scope: OmpUsageScope,
  filteredDaily: OmpUsageDailyAggregate[],
  filteredSessions: OmpUsageSession[]
): OmpUsageBreakdownRow[] {
  const rows = new Map<string, OmpUsageBreakdownRow>()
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
    existing.estimatedCostUsd = addOmpCost(existing.estimatedCostUsd, daily.estimatedCostUsd)
    addTotals(existing, daily)
    rows.set(key, existing)
  }

  countScopedBreakdownSessions(rows, kind, scope, filteredSessions)

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}
