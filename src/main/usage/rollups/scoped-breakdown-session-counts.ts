type ScopedBreakdownSession = {
  locationBreakdown: readonly { locationKey: string; worktreeId: string | null }[]
  locationModelBreakdown: readonly { modelKey: string; worktreeId: string | null }[]
}

/** Counts one session on each row it touched, however often a key repeats. */
export function countSessionOnce<Entry>(
  rows: ReadonlyMap<string, { sessions: number }>,
  entries: readonly Entry[],
  keyOf: (entry: Entry) => string
): void {
  const seen = new Set<string>()
  for (const entry of entries) {
    const key = keyOf(entry)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const row = rows.get(key)
    if (row) {
      row.sessions++
    }
  }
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
    countSessionOnce(rows, keys, (key) => key)
  }
}
