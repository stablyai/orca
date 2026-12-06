import type { QwenUsagePersistedFile } from './types'

/** Backfill old caches in both the main process and scan worker. */
export function normalizeQwenUsagePersistedFiles(
  files: QwenUsagePersistedFile[] | undefined
): QwenUsagePersistedFile[] {
  return (files ?? []).map((file) => {
    // Missing projections are unusable; clear the checkpoint so the scanner rereads from byte 0.
    const hasProjections = Array.isArray(file.sessions) && Array.isArray(file.dailyAggregates)
    return {
      ...file,
      // Keep claims so a deleted owner still frees them for deferred reclaim.
      ...(hasProjections ? {} : { sessions: [], dailyAggregates: [], mtimeMs: -1, size: -1 }),
      ownedEventKeys: file.ownedEventKeys ?? [],
      hasDeferredClaims: file.hasDeferredClaims ?? true,
      sessionCwd: file.sessionCwd ?? null,
      inheritedCwd: file.inheritedCwd ?? null,
      parseCheckpoint: hasProjections ? (file.parseCheckpoint ?? null) : null,
      unresolvedSessionIds: file.unresolvedSessionIds ?? [],
      cwdIndexFingerprint: file.cwdIndexFingerprint ?? ''
    }
  })
}
