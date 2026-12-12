import { highestUsageKey } from '../usage/rollups/highest-usage-key'
import type {
  MistralVibeUsageBreakdownKind,
  MistralVibeUsageBreakdownRow,
  MistralVibeUsageDailyPoint,
  MistralVibeUsageRange,
  MistralVibeUsageScope,
  MistralVibeUsageSessionRow,
  MistralVibeUsageSummary
} from '../../shared/agent-usage/analytics/mistral-vibe-usage-types'
import type { MistralVibeUsageDailyAggregate, MistralVibeUsageSession } from './types'

type TokenTotals = Pick<
  MistralVibeUsageDailyAggregate,
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'outputTokens'
  | 'reasoningOutputTokens'
  | 'totalTokens'
  | 'estimatedCostUsd'
  | 'unpricedTokens'
>

function emptyTotals(): TokenTotals {
  return {
    estimatedCostUsd: 0,
    unpricedTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
}

function reportedCost(totals: TokenTotals) {
  return totals.totalTokens > totals.unpricedTokens ? totals.estimatedCostUsd : null
}

function addTotals(target: TokenTotals, row: TokenTotals): void {
  target.estimatedCostUsd += row.estimatedCostUsd
  target.unpricedTokens += row.unpricedTokens
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildMistralVibeUsageSummary(
  scope: MistralVibeUsageScope,
  range: MistralVibeUsageRange,
  filteredDaily: MistralVibeUsageDailyAggregate[],
  filteredSessions: MistralVibeUsageSession[]
): MistralVibeUsageSummary {
  const totals = emptyTotals()
  let events = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()
  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    const model = row.model ?? 'Unknown model'
    byModel.set(model, (byModel.get(model) ?? 0) + row.totalTokens)
    byProject.set(row.projectLabel, (byProject.get(row.projectLabel) ?? 0) + row.totalTokens)
  }
  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    ...totals,
    estimatedCostUsd: reportedCost(totals),
    topModel: highestUsageKey(byModel),
    topProject: highestUsageKey(byProject),
    hasAnyMistralVibeData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildMistralVibeUsageDailyPoints(
  filteredDaily: MistralVibeUsageDailyAggregate[]
): MistralVibeUsageDailyPoint[] {
  const byDay = new Map<string, MistralVibeUsageDailyPoint & TokenTotals>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()]
    .sort((left, right) => left.day.localeCompare(right.day))
    .map((row) => ({ ...row, estimatedCostUsd: reportedCost(row) }))
}

export function buildMistralVibeUsageBreakdownRows(
  kind: MistralVibeUsageBreakdownKind,
  scope: MistralVibeUsageScope,
  filteredDaily: MistralVibeUsageDailyAggregate[],
  filteredSessions: MistralVibeUsageSession[]
): MistralVibeUsageBreakdownRow[] {
  const rows = new Map<string, MistralVibeUsageBreakdownRow & TokenTotals>()
  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? { key, label, sessions: 0, events: 0, ...emptyTotals() }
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

  return [...rows.values()]
    .sort((left, right) => right.totalTokens - left.totalTokens)
    .map((row) => ({ ...row, estimatedCostUsd: reportedCost(row) }))
}

export function buildMistralVibeUsageRecentSessions(
  filteredSessions: MistralVibeUsageSession[],
  scope: MistralVibeUsageScope,
  limit = 10
): MistralVibeUsageSessionRow[] {
  return filteredSessions.slice(0, limit).map((session) => {
    const locations = session.locationBreakdown.filter(
      (row) => scope === 'all' || row.worktreeId !== null
    )
    const models = new Set(
      session.locationModelBreakdown
        .filter((row) => scope === 'all' || row.worktreeId !== null)
        .map((row) => row.modelLabel)
    )
    const totals = emptyTotals()
    let events = 0
    for (const row of locations) {
      addTotals(totals, row)
      events += row.eventCount
    }
    return {
      sessionId: session.sessionId,
      lastActiveAt: session.lastTimestamp,
      durationMinutes: Math.max(
        0,
        Math.round(
          (Date.parse(session.lastTimestamp) - Date.parse(session.firstTimestamp)) / 60_000
        )
      ),
      projectLabel:
        locations.length === 1 ? locations[0].projectLabel : session.primaryProjectLabel,
      model: models.size === 1 ? [...models][0] : session.primaryModel,
      events,
      ...totals,
      estimatedCostUsd: reportedCost(totals)
    }
  })
}
