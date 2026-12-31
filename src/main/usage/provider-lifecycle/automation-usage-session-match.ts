const AUTOMATION_ATTRIBUTION_WINDOW_MS = 5 * 60_000

type RunWorktreeEntry = { worktreeId: string | null }

type AutomationUsageSession = {
  sessionId: string
  firstTimestamp: string
  lastTimestamp: string
  locationBreakdown: readonly RunWorktreeEntry[]
}

type AutomationRunMatchInput = {
  worktreeId: string | null
  terminalSessionId: string | null
  providerSessionId: string | null
  startedAt: number
  completedAt: number
}

/** A null run worktree must not scope to null-location rows. */
export function isRunWorktreeEntry(worktreeId: string | null, entry: RunWorktreeEntry): boolean {
  return worktreeId !== null && entry.worktreeId === worktreeId
}

export function matchAutomationUsageSessions<T extends AutomationUsageSession>(
  sessions: readonly T[],
  run: AutomationRunMatchInput
): { candidates: T[]; windowEnd: number } {
  const earliestSessionStart = run.startedAt - AUTOMATION_ATTRIBUTION_WINDOW_MS
  const windowEnd = run.completedAt + AUTOMATION_ATTRIBUTION_WINDOW_MS
  const candidates = sessions.filter((session) => {
    if (run.providerSessionId && session.sessionId !== run.providerSessionId) {
      return false
    }
    const first = new Date(session.firstTimestamp).getTime()
    const last = new Date(session.lastTimestamp).getTime()
    if (!Number.isFinite(first) || !Number.isFinite(last)) {
      return false
    }
    // Why: a reused chat's session predates follow-up runs and holds their earlier turns' usage.
    if (run.providerSessionId) {
      return first >= run.startedAt && last <= windowEnd
    }
    if (session.sessionId === run.terminalSessionId) {
      return true
    }
    if (
      first < earliestSessionStart ||
      first > windowEnd ||
      last < run.startedAt ||
      last > windowEnd
    ) {
      return false
    }
    return session.locationBreakdown.some((entry) => isRunWorktreeEntry(run.worktreeId, entry))
  })
  return { candidates, windowEnd }
}

/** The run's chat session when it started before the run, so its usage must be read by turn time. */
export function findPinnedSessionBeforeRun<T extends AutomationUsageSession>(
  sessions: readonly T[],
  run: { providerSessionId?: string | null; startedAt: number | null }
): T | null {
  if (!run.providerSessionId || run.startedAt === null) {
    return null
  }
  const pinned = sessions.find((session) => session.sessionId === run.providerSessionId)
  if (!pinned) {
    return null
  }
  const first = new Date(pinned.firstTimestamp).getTime()
  return Number.isFinite(first) && first < run.startedAt ? pinned : null
}
