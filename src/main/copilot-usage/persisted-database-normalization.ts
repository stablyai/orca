import type { CopilotUsagePersistedDatabase } from './types'

/** Backfill old caches in both the main process and scan worker. */
export function normalizeCopilotUsagePersistedDatabases(
  databases: CopilotUsagePersistedDatabase[] | undefined
): CopilotUsagePersistedDatabase[] {
  return (databases ?? []).map((database) => ({
    ...database,
    walMtimeMs: database.walMtimeMs ?? 0,
    ownedEventKeys: database.ownedEventKeys ?? [],
    hasDeferredClaims: database.hasDeferredClaims ?? true,
    // A record missing a projection must be reread, not reused as zero usage. Applied last so
    // the -1 fingerprint sentinel is not overwritten by the defaults above.
    ...(Array.isArray(database.sessions) && Array.isArray(database.dailyAggregates)
      ? {}
      : { sessions: [], dailyAggregates: [], mtimeMs: -1, walMtimeMs: -1, size: -1 })
  }))
}
