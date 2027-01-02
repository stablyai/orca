import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import { countScopedBreakdownSessions } from '../usage/rollups/scoped-breakdown-session-counts'
import type {
  PiUsageBreakdownKind,
  PiUsageBreakdownRow,
  PiUsageDailyPoint,
  PiUsageRange,
  PiUsageScope,
  PiUsageSummary
} from '#shared/agent-usage/analytics/pi-usage-types'
import type { PiUsageDailyAggregate, PiUsageSession } from './types'

/** Null means nothing priced yet; an unpriced response adds nothing and is counted separately. */
export function addPiUsageCost(left: number | null, right: number | null): number | null {
  if (left === null && right === null) {
    return null
  }
  return (left ?? 0) + (right ?? 0)
}

type TokenTotals = Pick<
  PiUsageDailyPoint,
  'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningOutputTokens' | 'totalTokens'
>

function emptyTotals(): TokenTotals & { estimatedCostUsd: number | null; unpricedEvents: number } {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    unpricedEvents: 0
  }
}

function addTotals(target: ReturnType<typeof emptyTotals>, row: PiUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
  target.estimatedCostUsd = addPiUsageCost(target.estimatedCostUsd, row.estimatedCostUsd)
  target.unpricedEvents += row.unpricedEvents
}

export function buildPiUsageSummary(
  scope: PiUsageScope,
  range: PiUsageRange,
  filteredDaily: PiUsageDailyAggregate[],
  filteredSessions: PiUsageSession[]
): PiUsageSummary {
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
    hasAnyPiData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildPiUsageDailyPoints(
  filteredDaily: PiUsageDailyAggregate[]
): PiUsageDailyPoint[] {
  const byDay = new Map<string, PiUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildPiUsageBreakdownRows(
  kind: PiUsageBreakdownKind,
  scope: PiUsageScope,
  filteredDaily: PiUsageDailyAggregate[],
  filteredSessions: PiUsageSession[]
): PiUsageBreakdownRow[] {
  const rows = new Map<string, PiUsageBreakdownRow>()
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
