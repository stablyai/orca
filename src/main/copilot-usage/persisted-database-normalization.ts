import type { CopilotUsagePersistedDatabase } from './types'

/**
 * A malformed record is reread (null fingerprint), never reused as zero usage or ownership.
 * Worktree reattribution marks records with `mtimeMs: -1`; the fingerprint ignores mtimeMs, so honor
 * the marker here while keeping the record's ownership for this scan's claims.
 */
export function normalizeCopilotUsagePersistedDatabases(
  databases: CopilotUsagePersistedDatabase[] | undefined
): CopilotUsagePersistedDatabase[] {
  return (databases ?? []).map((database) => {
    if (
      !Array.isArray(database.sessions) ||
      !Array.isArray(database.dailyAggregates) ||
      !Array.isArray(database.ownedEventKeys) ||
      typeof database.hasDeferredClaims !== 'boolean'
    ) {
      return {
        path: database.path,
        fingerprint: null,
        sessions: [],
        dailyAggregates: [],
        ownedEventKeys: [],
        hasDeferredClaims: true
      }
    }
    return 'mtimeMs' in database ? { ...database, fingerprint: null } : database
  })
}
