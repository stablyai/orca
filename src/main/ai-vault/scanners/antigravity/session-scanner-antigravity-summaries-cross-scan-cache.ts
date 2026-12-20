import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { DIRECTORY_MTIME_GRANULARITY_MS } from '../../discovery/session-discovery-stat-cache'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'

const MAX_CACHED_SUMMARY_DBS = 512
const MAX_CACHED_IDS_PER_DB = 2_048

export type SummaryDbProbe = {
  signature: string | null
  newestMtimeMs: number
}

export type CachedSummaryDbEntry = {
  signature: string
  observedAt: number
  newestMtimeMs: number
  schemaMissing: boolean
  values: Map<string, string | null>
}

// Cross-scan stat-fingerprinted cache so warm uncached scans skip worker SQLite opens on quiet DBs.
const summaryCrossScanCache = new Map<string, CachedSummaryDbEntry>()

export function summaryCrossScanCacheKey(which: 'workspaces' | 'titles', dbPath: string): string {
  return `${which}\0${dbPath}`
}

export function deleteCachedSummaryDb(key: string): void {
  summaryCrossScanCache.delete(key)
}

export function getReusableCachedSummaryDb(
  key: string,
  probe: SummaryDbProbe
): CachedSummaryDbEntry | undefined {
  if (probe.signature === null) {
    return undefined
  }
  const entry = summaryCrossScanCache.get(key)
  if (!entry) {
    return undefined
  }
  summaryCrossScanCache.delete(key)
  summaryCrossScanCache.set(key, entry)
  if (
    entry.signature !== probe.signature ||
    entry.observedAt - entry.newestMtimeMs < DIRECTORY_MTIME_GRANULARITY_MS
  ) {
    return undefined
  }
  return entry
}

export function storeCachedSummaryDb(
  key: string,
  probe: SummaryDbProbe,
  ids: readonly string[],
  fetched: ReadonlyMap<string, string> | null
): void {
  if (probe.signature === null) {
    return
  }
  const values = new Map<string, string | null>()
  if (fetched !== null) {
    recordCachedSummaryValues(values, ids, fetched)
  }
  summaryCrossScanCache.delete(key)
  summaryCrossScanCache.set(key, {
    signature: probe.signature,
    observedAt: Date.now(),
    newestMtimeMs: probe.newestMtimeMs,
    schemaMissing: fetched === null,
    values
  })
  while (summaryCrossScanCache.size > MAX_CACHED_SUMMARY_DBS) {
    const oldest = summaryCrossScanCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    summaryCrossScanCache.delete(oldest)
  }
}

export function recordCachedSummaryValues(
  values: Map<string, string | null>,
  ids: readonly string[],
  resolved: ReadonlyMap<string, string>
): void {
  for (const id of ids) {
    values.delete(id)
    values.set(id, resolved.get(id) ?? null)
    while (values.size > MAX_CACHED_IDS_PER_DB) {
      const oldest = values.keys().next().value
      if (oldest === undefined) {
        break
      }
      values.delete(oldest)
    }
  }
}

export function commitCachedSummaryRead(args: {
  cacheKey: string
  probe: SummaryDbProbe
  cached: CachedSummaryDbEntry | undefined
  conversationIds: readonly string[]
  fetchedIds: readonly string[]
  fetched: Map<string, string> | null
  hadTransientFailure: boolean
  disposed: boolean
}): Map<string, string> | null {
  const { cacheKey, probe, cached, conversationIds, fetchedIds, fetched, hadTransientFailure } =
    args
  if (cached) {
    if (fetched === null) {
      if (!hadTransientFailure && !args.disposed) {
        cached.schemaMissing = true
        cached.values.clear()
      }
      return null
    }
    const combined = pickCachedSummaryValues(cached.values, conversationIds, fetched)
    if (!hadTransientFailure && !args.disposed) {
      recordCachedSummaryValues(cached.values, fetchedIds, fetched)
    }
    return combined
  }
  if (!hadTransientFailure && !args.disposed) {
    storeCachedSummaryDb(cacheKey, probe, fetchedIds, fetched)
  }
  return fetched
}

export function pickCachedSummaryValues(
  cached: ReadonlyMap<string, string | null>,
  ids: readonly string[],
  overlay?: ReadonlyMap<string, string>
): Map<string, string> {
  const result = new Map<string, string>()
  for (const id of ids) {
    const value = overlay?.get(id) ?? cached.get(id)
    if (value) {
      result.set(id, value)
    }
  }
  return result
}

function isMissingFileError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function rethrowIfAborted(error: unknown, signal?: AbortSignal): void {
  throwIfAiVaultScanCancelled(signal)
  if (error instanceof Error && error.name === 'AbortError') {
    throw error
  }
}

/** Stat `<db>` and `<db>-wal` to validate existence and build a cross-scan fingerprint. */
export async function probeAntigravitySummaryDb(args: {
  dbPath: string
  signal?: AbortSignal
  isDisposed: () => boolean
  onTransientStatFailure: () => void
}): Promise<SummaryDbProbe | null> {
  const { dbPath, signal } = args
  let stats
  try {
    stats = await wslGatedStat(dbPath, 'scan', signal)
  } catch (error) {
    rethrowIfAborted(error, signal)
    if (!isMissingFileError(error)) {
      args.onTransientStatFailure()
    }
    return null
  }
  if (args.isDisposed() || !stats.isFile()) {
    return null
  }
  let walSig = 'none'
  let newestMtimeMs = stats.mtimeMs
  let walVerified = true
  try {
    const walStats = await wslGatedStat(`${dbPath}-wal`, 'scan', signal)
    // Read-only WAL opens can create/remove a 0-byte -wal file; treat empty WAL as absent.
    if (walStats.isFile() && walStats.size > 0) {
      walSig = `${walStats.size}:${walStats.mtimeMs}:${walStats.ctimeMs}`
      newestMtimeMs = Math.max(newestMtimeMs, walStats.mtimeMs)
    }
  } catch (error) {
    rethrowIfAborted(error, signal)
    if (!isMissingFileError(error)) {
      walVerified = false
    }
  }
  return {
    signature: walVerified
      ? `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}|${walSig}`
      : null,
    newestMtimeMs
  }
}
