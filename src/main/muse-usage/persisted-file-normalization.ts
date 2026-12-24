import type { MuseUsagePersistedFile } from './types'

/** Backfill old caches in both the main process and scan worker. */
export function normalizeMuseUsagePersistedFiles(
  files: MuseUsagePersistedFile[] | undefined
): MuseUsagePersistedFile[] {
  return (files ?? []).map((file) => {
    const projected = Array.isArray(file.sessions) && Array.isArray(file.dailyAggregates)
    // Only complete records keep their identity so the worker persists any repairs.
    if (
      projected &&
      Array.isArray(file.ownedEventKeys) &&
      typeof file.hasDeferredClaims === 'boolean' &&
      (file.sessionCwd === null || typeof file.sessionCwd === 'string') &&
      (file.inheritedCwd === null || typeof file.inheritedCwd === 'string')
    ) {
      return file
    }
    return {
      ...file,
      // Reparse missing projections while keeping claims for owner deletion.
      ...(projected ? {} : { sessions: [], dailyAggregates: [], mtimeMs: -1, size: -1 }),
      ownedEventKeys: file.ownedEventKeys ?? [],
      hasDeferredClaims: file.hasDeferredClaims ?? true,
      sessionCwd: file.sessionCwd ?? null,
      inheritedCwd: file.inheritedCwd ?? null
    }
  })
}
