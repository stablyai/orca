import type { QwenUsagePersistedFile } from './types'

function isUsablePersistedFile(file: QwenUsagePersistedFile): boolean {
  return (
    typeof file.path === 'string' &&
    typeof file.size === 'number' &&
    typeof file.mtimeMs === 'number' &&
    Array.isArray(file.sessions) &&
    Array.isArray(file.dailyAggregates) &&
    Array.isArray(file.eventKeys) &&
    Array.isArray(file.deferredEventKeys) &&
    Array.isArray(file.sessionCwds)
  )
}

/** Drop malformed cache entries; the scanner treats their shards as new and rereads them. */
export function normalizeQwenUsagePersistedFiles(
  files: QwenUsagePersistedFile[] | undefined
): QwenUsagePersistedFile[] {
  return (files ?? []).filter(isUsablePersistedFile).map((file) => ({
    ...file,
    fileId: typeof file.fileId === 'string' ? file.fileId : null,
    hasDeferredClaims: false,
    parseCheckpoint: file.parseCheckpoint ?? null
  }))
}
