import type { OpenCodeUsagePersistedDatabase } from './types'

type CostEntry = { estimatedCostUsd: number | null }
type Projections = Pick<OpenCodeUsagePersistedDatabase, 'sessions' | 'dailyAggregates'>

/** Normalize legacy cache cost fields without Electron so scan workers can use it. */
export function normalizeOpenCodeUsagePersistedDatabases(
  databases: OpenCodeUsagePersistedDatabase[] | undefined,
  onRepair?: () => void
): OpenCodeUsagePersistedDatabase[] {
  return (databases ?? []).map((database) => {
    // Reparse missing projections while keeping claims for owner deletion.
    if (!Array.isArray(database.sessions) || !Array.isArray(database.dailyAggregates)) {
      onRepair?.()
      return { ...database, sessions: [], dailyAggregates: [], mtimeMs: -1, size: -1 }
    }
    return { ...database, ...normalizeOpenCodeUsageProjections(database, onRepair) }
  })
}

export function normalizeOpenCodeUsageProjections(
  { sessions, dailyAggregates }: Projections,
  onRepair?: () => void
): Projections {
  function cost(entry: CostEntry): number | null {
    if (entry.estimatedCostUsd === undefined) {
      onRepair?.()
      return null
    }
    return entry.estimatedCostUsd
  }

  function normalizeEntry<T extends CostEntry>(entry: T): T {
    return { ...entry, estimatedCostUsd: cost(entry) }
  }

  function normalizeBreakdown<T extends CostEntry>(rows: T[] | null | undefined): T[] {
    if (rows == null) {
      onRepair?.()
      return []
    }
    return rows.map(normalizeEntry)
  }

  return {
    sessions: sessions.map((session) => ({
      ...session,
      estimatedCostUsd: cost(session),
      locationBreakdown: normalizeBreakdown(session.locationBreakdown),
      modelBreakdown: normalizeBreakdown(session.modelBreakdown),
      locationModelBreakdown: normalizeBreakdown(session.locationModelBreakdown)
    })),
    dailyAggregates: dailyAggregates.map(normalizeEntry)
  }
}
