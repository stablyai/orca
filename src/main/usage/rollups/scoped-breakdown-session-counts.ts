type ScopedBreakdownSession = {
  locationBreakdown: readonly { locationKey: string; worktreeId: string | null }[]
  locationModelBreakdown: readonly { modelKey: string; worktreeId: string | null }[]
}

/** Counts each session once per breakdown row it touched within scope. */
export function countScopedBreakdownSessions(
  rows: ReadonlyMap<string, { sessions: number }>,
  kind: 'model' | 'project',
  scope: 'orca' | 'all',
  sessions: readonly ScopedBreakdownSession[]
): void {
  for (const session of sessions) {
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
}
