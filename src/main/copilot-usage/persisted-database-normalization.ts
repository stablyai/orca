import type { CopilotUsagePersistedDatabase } from './types'

/** A malformed record is reread (null fingerprint), never reused as zero usage or ownership. */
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
          fingerprint: null,
          sessions: [],
          dailyAggregates: [],
          ownedEventKeys: [],
          hasDeferredClaims: true
        }
  )
}
