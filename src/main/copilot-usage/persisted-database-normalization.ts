import type { CopilotUsagePersistedDatabase } from './types'

/** A malformed record is reread (sentinel fingerprint), never reused as zero usage or ownership. */
export function normalizeCopilotUsagePersistedDatabases(
  databases: CopilotUsagePersistedDatabase[] | undefined
): CopilotUsagePersistedDatabase[] {
  return (databases ?? []).map((database) =>
    Array.isArray(database.sessions) &&
    Array.isArray(database.dailyAggregates) &&
    Array.isArray(database.ownedEventKeys) &&
    typeof database.hasDeferredClaims === 'boolean'
      ? database
      : {
          path: database.path,
          mtimeMs: -1,
          walMtimeMs: -1,
          size: -1,
          sessions: [],
          dailyAggregates: [],
          ownedEventKeys: [],
          hasDeferredClaims: true
        }
  )
}
