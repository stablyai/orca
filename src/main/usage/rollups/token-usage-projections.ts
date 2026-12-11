import { highestUsageKey } from './highest-usage-key'
import type {
  TokenUsageBreakdownKind,
  TokenUsageBreakdownRow,
  TokenUsageDailyPoint,
  TokenUsageRange,
  TokenUsageScope,
  TokenUsageSessionRow,
  TokenUsageSummary
} from '../../../shared/agent-usage/analytics/token-usage-types'
import type { UsageDailyAggregate, UsageSession } from './usage-rollup-records'
export type TokenUsageDailyAggregate = UsageDailyAggregate<Record<never, never>>
export type TokenUsageSession = UsageSession<Record<never, never>>

type TokenTotals = Pick<
  TokenUsageDailyPoint,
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

function addTotals(target: TokenTotals, row: TokenUsageDailyAggregate): void {
  target.inputTokens += row.inputTokens
  target.cachedInputTokens += row.cachedInputTokens
  target.outputTokens += row.outputTokens
  target.reasoningOutputTokens += row.reasoningOutputTokens
  target.totalTokens += row.totalTokens
}

export function buildTokenUsageSummary(
  scope: TokenUsageScope,
  range: TokenUsageRange,
  filteredDaily: TokenUsageDailyAggregate[],
  filteredSessions: TokenUsageSession[],
  projectIdentity: 'label' | 'key' = 'label'
): TokenUsageSummary {
  const totals = emptyTotals()
  let events = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()
  const projectLabels = new Map<string, string>()
  for (const row of filteredDaily) {
    addTotals(totals, row)
    events += row.eventCount
    const model = row.model ?? 'Unknown model'
    byModel.set(model, (byModel.get(model) ?? 0) + row.totalTokens)
    const key = projectIdentity === 'key' ? row.projectKey : row.projectLabel
    projectLabels.set(key, row.projectLabel)
    byProject.set(key, (byProject.get(key) ?? 0) + row.totalTokens)
  }
  return {
    scope,
    range,
    sessions: filteredSessions.length,
    events,
    ...totals,
    topModel: highestUsageKey(byModel),
    topProject: projectLabels.get(highestUsageKey(byProject) ?? '') ?? null
  }
}

export function buildTokenUsageDailyPoints(
  filteredDaily: TokenUsageDailyAggregate[]
): TokenUsageDailyPoint[] {
  const byDay = new Map<string, TokenUsageDailyPoint>()
  for (const row of filteredDaily) {
    const existing = byDay.get(row.day) ?? { day: row.day, ...emptyTotals() }
    addTotals(existing, row)
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildTokenUsageBreakdownRows(
  kind: TokenUsageBreakdownKind,
  scope: TokenUsageScope,
  filteredDaily: TokenUsageDailyAggregate[],
  filteredSessions: TokenUsageSession[]
): TokenUsageBreakdownRow[] {
  const rows = new Map<string, TokenUsageBreakdownRow>()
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

  return [...rows.values()].sort((left, right) => right.totalTokens - left.totalTokens)
}

export function buildTokenUsageRecentSessions(
  filteredSessions: TokenUsageSession[],
  limit = 10
): TokenUsageSessionRow[] {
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
