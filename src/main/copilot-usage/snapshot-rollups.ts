import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import { countScopedBreakdownSessions } from '../usage/rollups/scoped-breakdown-session-counts'
import type {
  CopilotUsageBreakdownKind,
  CopilotUsageBreakdownRow,
  CopilotUsageDailyPoint,
  CopilotUsageRange,
  CopilotUsageScope,
  CopilotUsageSummary
} from '../../shared/agent-usage/analytics/copilot-usage-types'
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
