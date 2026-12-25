import type { UsageSession } from './usage-rollup-records'

type ScopedRecentSession = Pick<
  UsageSession<object>,
  | 'sessionId'
  | 'firstTimestamp'
  | 'lastTimestamp'
  | 'primaryModel'
  | 'primaryProjectLabel'
  | 'locationBreakdown'
  | 'locationModelBreakdown'
>

function getScopedSessionPrimaryModel(
  session: ScopedRecentSession,
  scope: 'orca' | 'all'
): string | null {
  if (scope === 'all') {
    return session.primaryModel
  }
  const models = new Map<string, string>()
  for (const entry of session.locationModelBreakdown) {
    if (entry.worktreeId !== null && !models.has(entry.modelKey)) {
      models.set(entry.modelKey, entry.modelLabel)
    }
  }
  if (models.size === 0) {
    return session.primaryModel
  }
  if (models.size === 1) {
    return models.values().next().value ?? null
  }
  return 'Mixed models'
}

export function buildScopedUsageSessionRow(session: ScopedRecentSession, scope: 'orca' | 'all') {
  const scopedLocations =
    scope === 'all'
      ? session.locationBreakdown
      : session.locationBreakdown.filter((entry) => entry.worktreeId !== null)
  const totals = {
    events: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
  for (const entry of scopedLocations) {
    totals.events += entry.eventCount
    totals.inputTokens += entry.inputTokens
    totals.cachedInputTokens += entry.cachedInputTokens
    totals.outputTokens += entry.outputTokens
    totals.reasoningOutputTokens += entry.reasoningOutputTokens
    totals.totalTokens += entry.totalTokens
  }
  return {
    sessionId: session.sessionId,
    lastActiveAt: session.lastTimestamp,
    durationMinutes: Math.max(
      0,
      Math.round(
        (new Date(session.lastTimestamp).getTime() - new Date(session.firstTimestamp).getTime()) /
          60_000
      )
    ),
    projectLabel:
      scopedLocations.length > 1
        ? 'Multiple locations'
        : (scopedLocations[0]?.projectLabel ?? session.primaryProjectLabel),
    model: getScopedSessionPrimaryModel(session, scope),
    ...totals
  }
}

export function buildScopedUsageRecentSessions(
  scope: 'orca' | 'all',
  filteredSessions: readonly ScopedRecentSession[],
  limit = 10
) {
  return filteredSessions
    .slice(0, limit)
    .map((session) => buildScopedUsageSessionRow(session, scope))
}
