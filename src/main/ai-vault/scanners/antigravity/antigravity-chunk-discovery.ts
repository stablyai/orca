import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { wslGatedReaddir } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import {
  DIRECTORY_MTIME_GRANULARITY_MS,
  type SessionDiscoveryStatCache
} from '../../discovery/session-discovery-stat-cache'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { FileWithMtime } from '../../session-scanner-types'
import { lstatRealDirectory, lstatRegularChunkFile } from './antigravity-chunk-fs'
import {
  ANTIGRAVITY_CHUNK_KINDS,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from './session-scanner-antigravity-paths'

const MAX_CACHED_CHUNK_SERIES = 2048
// Bounds fast-path trust when callers pass no statCache (matches indexer full-sweep cadence).
const FAST_PATH_NO_STAT_CACHE_TTL_MS = 5 * 60_000

type ChunkAnchor = { path: string; dev: number; ino: number; nlink: number }
type CachedChunkSeries = {
  dirMtimeMs: number
  dirObservedAt: number
  anchor: ChunkAnchor | null
  chunkCount: number
  prefixBytes: number
  prefixMaxMtimeMs: number
  tailName: string | null
}
type ObservedSeries = { file: FileWithMtime | null; dirMissing: boolean; wslFailed: boolean }

const chunkSeriesCache = new Map<string, CachedChunkSeries>()
const missingFullChunkDirCache = new Map<string, { dirMtimeMs: number; observedAt: number }>()

function setBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_CACHED_CHUNK_SERIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

function pastGranularityGuard(observedAt: number, mtimeMs: number): boolean {
  return observedAt - mtimeMs >= DIRECTORY_MTIME_GRANULARITY_MS
}

function fastPathWithinTtl(observedAt: number, statCache?: SessionDiscoveryStatCache): boolean {
  return statCache !== undefined || Date.now() - observedAt < FAST_PATH_NO_STAT_CACHE_TTL_MS
}

export async function observeChunkedLogsDir(
  logsDir: string,
  issues: AiVaultScanIssue[],
  statCache?: SessionDiscoveryStatCache,
  signal?: AbortSignal
): Promise<FileWithMtime | null> {
  throwIfAiVaultScanCancelled(signal)
  const chunksDir = join(logsDir, 'chunks')
  const { stat: chunksStat } = await lstatRealDirectory(chunksDir, issues, signal)
  if (!chunksStat) {
    missingFullChunkDirCache.delete(chunksDir)
    for (const kind of ANTIGRAVITY_CHUNK_KINDS) {
      chunkSeriesCache.delete(join(chunksDir, kind))
    }
    return null
  }
  const forceFullRestat = statCache !== undefined && !statCache.isReusing
  const missingFull = !forceFullRestat ? missingFullChunkDirCache.get(chunksDir) : undefined
  const skipMissingFull =
    missingFull !== undefined &&
    missingFull.dirMtimeMs === chunksStat.mtimeMs &&
    pastGranularityGuard(missingFull.observedAt, missingFull.dirMtimeMs) &&
    fastPathWithinTtl(missingFull.observedAt, statCache)

  let emptyFallback: FileWithMtime | null = null
  for (const kind of ANTIGRAVITY_CHUNK_KINDS) {
    if (kind === 'transcript_full' && skipMissingFull) {
      continue
    }
    throwIfAiVaultScanCancelled(signal)
    const series = await observeChunkSeries(join(chunksDir, kind), issues, statCache, signal)
    if (kind === 'transcript_full') {
      if (series.dirMissing && !series.wslFailed) {
        setBounded(missingFullChunkDirCache, chunksDir, {
          dirMtimeMs: chunksStat.mtimeMs,
          observedAt: Date.now()
        })
      } else {
        missingFullChunkDirCache.delete(chunksDir)
      }
    }
    if (!series.file) {
      continue
    }
    if ((series.file.sizeBytes ?? 0) > 0) {
      return series.file
    }
    emptyFallback ??= series.file
  }
  return emptyFallback
}

async function observeChunkSeries(
  seriesDir: string,
  issues: AiVaultScanIssue[],
  statCache?: SessionDiscoveryStatCache,
  signal?: AbortSignal
): Promise<ObservedSeries> {
  const { stat: dirStat, missing, wslFailed } = await lstatRealDirectory(seriesDir, issues, signal)
  if (!dirStat) {
    chunkSeriesCache.delete(seriesDir)
    return { file: null, dirMissing: missing, wslFailed }
  }

  const forceFullRestat = statCache !== undefined && !statCache.isReusing
  statCache?.observeDirectory(seriesDir, dirStat.mtimeMs)
  const cached = chunkSeriesCache.get(seriesDir)
  if (
    !forceFullRestat &&
    cached &&
    cached.dirMtimeMs === dirStat.mtimeMs &&
    pastGranularityGuard(cached.dirObservedAt, cached.dirMtimeMs) &&
    fastPathWithinTtl(cached.dirObservedAt, statCache)
  ) {
    const fast = await reuseUnchangedChunkSeries(seriesDir, cached, issues, statCache, signal)
    if (fast !== undefined) {
      return fast
    }
  }

  let entries: Dirent[]
  try {
    entries = await wslGatedReaddir(seriesDir, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof WslTranscriptFsError) {
      recordSessionScanIssue(issues, {
        agent: 'antigravity',
        path: seriesDir,
        ...scanIssueTextFromError(error)
      })
      return { file: null, dirMissing: false, wslFailed: true }
    }
    return { file: null, dirMissing: isMissingTranscriptPathError(error), wslFailed: false }
  }
  return statChunkSeriesEntries(seriesDir, dirStat.mtimeMs, entries, issues, statCache, signal)
}

async function reuseUnchangedChunkSeries(
  seriesDir: string,
  cached: CachedChunkSeries,
  issues: AiVaultScanIssue[],
  statCache?: SessionDiscoveryStatCache,
  signal?: AbortSignal
): Promise<ObservedSeries | undefined> {
  if (cached.chunkCount === 0 || !cached.anchor || !cached.tailName) {
    return { file: null, dirMissing: false, wslFailed: false }
  }
  const reused = statCache?.reusable(cached.anchor.path)
  if (reused) {
    return {
      file: { ...reused.file, modifiedAt: new Date(reused.file.mtimeMs).toISOString() },
      dirMissing: false,
      wslFailed: false
    }
  }
  const tailPath = join(seriesDir, cached.tailName)
  const { stat: tailStat, wslFailed } = await lstatRegularChunkFile(tailPath, issues, signal)
  if (wslFailed) {
    return { file: null, dirMissing: false, wslFailed: true }
  }
  if (!tailStat) {
    return undefined
  }
  const anchor =
    cached.chunkCount === 1
      ? { path: tailPath, dev: tailStat.dev, ino: tailStat.ino, nlink: tailStat.nlink }
      : cached.anchor
  setBounded(chunkSeriesCache, seriesDir, { ...cached, anchor })
  const file = chunkSeriesFile(
    anchor,
    Math.max(cached.prefixMaxMtimeMs, tailStat.mtimeMs),
    cached.prefixBytes + tailStat.size
  )
  statCache?.observed(file.path, { file })
  return { file, dirMissing: false, wslFailed: false }
}

async function statChunkSeriesEntries(
  seriesDir: string,
  dirMtimeMs: number,
  entries: readonly Dirent[],
  issues: AiVaultScanIssue[],
  statCache?: SessionDiscoveryStatCache,
  signal?: AbortSignal
): Promise<ObservedSeries> {
  const names = entries
    .filter((entry) => entry.isFile() && isAntigravityChunkFileName(entry.name))
    .map((entry) => entry.name)
    .sort(compareAntigravityChunkFileNames)
  const observedAt = Date.now()
  if (names.length === 0) {
    setBounded(chunkSeriesCache, seriesDir, {
      dirMtimeMs,
      dirObservedAt: observedAt,
      anchor: null,
      chunkCount: 0,
      prefixBytes: 0,
      prefixMaxMtimeMs: Number.NEGATIVE_INFINITY,
      tailName: null
    })
    return { file: null, dirMissing: false, wslFailed: false }
  }

  let anchor: ChunkAnchor | null = null
  let chunkCount = 0
  let totalBytes = 0
  let maxMtimeMs = Number.NEGATIVE_INFINITY
  let prefixBytes = 0
  let prefixMaxMtimeMs = Number.NEGATIVE_INFINITY
  let tailName: string | null = null
  let tailBytes = 0
  let tailMtimeMs = Number.NEGATIVE_INFINITY

  for (const name of names) {
    throwIfAiVaultScanCancelled(signal)
    const chunkPath = join(seriesDir, name)
    const { stat, wslFailed } = await lstatRegularChunkFile(chunkPath, issues, signal)
    if (wslFailed) {
      return { file: null, dirMissing: false, wslFailed: true }
    }
    if (!stat) {
      continue
    }
    if (tailName !== null) {
      prefixBytes += tailBytes
      prefixMaxMtimeMs = Math.max(prefixMaxMtimeMs, tailMtimeMs)
    }
    chunkCount += 1
    anchor ??= { path: chunkPath, dev: stat.dev, ino: stat.ino, nlink: stat.nlink }
    totalBytes += stat.size
    maxMtimeMs = Math.max(maxMtimeMs, stat.mtimeMs)
    tailName = name
    tailBytes = stat.size
    tailMtimeMs = stat.mtimeMs
  }

  if (!anchor || !tailName || !Number.isFinite(maxMtimeMs)) {
    return { file: null, dirMissing: false, wslFailed: false }
  }
  setBounded(chunkSeriesCache, seriesDir, {
    dirMtimeMs,
    dirObservedAt: observedAt,
    anchor,
    chunkCount,
    prefixBytes,
    prefixMaxMtimeMs,
    tailName
  })
  const file = chunkSeriesFile(anchor, maxMtimeMs, totalBytes)
  statCache?.observed(file.path, { file })
  return { file, dirMissing: false, wslFailed: false }
}

function chunkSeriesFile(anchor: ChunkAnchor, mtimeMs: number, sizeBytes: number): FileWithMtime {
  return {
    path: anchor.path,
    mtimeMs,
    modifiedAt: new Date(mtimeMs).toISOString(),
    sizeBytes,
    dev: anchor.dev,
    ino: anchor.ino,
    nlink: anchor.nlink
  }
}
