import type { AntigravityUsagePersistedFile } from './types'

/** Backfill old caches in both the main process and scan worker. */
export function normalizeAntigravityUsagePersistedFiles(
  files: AntigravityUsagePersistedFile[] | undefined
): AntigravityUsagePersistedFile[] {
  return (files ?? []).map((file) => {
    const projected = Array.isArray(file.sessions) && Array.isArray(file.dailyAggregates)
    if (
      projected &&
      Array.isArray(file.ownedEventKeys) &&
      typeof file.hasDeferredClaims === 'boolean' &&
      (file.sessionCwd === null || typeof file.sessionCwd === 'string')
    ) {
      return file
    }
    return {
      ...file,
      ...(projected ? {} : { sessions: [], dailyAggregates: [], mtimeMs: -1, size: -1 }),
      ownedEventKeys: file.ownedEventKeys ?? [],
      hasDeferredClaims: file.hasDeferredClaims ?? true,
      sessionCwd: file.sessionCwd ?? null
    }
  })
}
