import type { execFile, execFileSync } from 'node:child_process'
import { mergeWindowsPathSegments } from './windows-path-segment-merge'
import { pruneOversizedWindowsPathSegments } from './windows-path-prune'
import {
  WindowsPathRegistryFallback,
  type RegistryPathRead
} from './windows-path-registry-fallback'
import {
  FAILED_REGISTRY_READS,
  WINDOWS_PATH_REGISTRY_KEYS,
  execFileRegQuery,
  readNativeRegistryPaths,
  readRegExePathsAsync,
  readRegExePathsSync,
  readRegistryHives
} from './windows-path-registry-query'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'

export { readRegistryHives }

type ExecFile = typeof execFile
type ExecFileSync = typeof execFileSync

type ReadWindowsPathOptions = {
  execFile?: ExecFile
  execFileSync?: ExecFileSync
  env?: NodeJS.ProcessEnv
  forceRefresh?: boolean
  /** Joins a read in progress only if it started at or after this time; else starts one. */
  startedAfter?: number
  platform?: NodeJS.Platform
  excludedShimDirs?: readonly string[]
}

const PERSISTED_WINDOWS_PATH_CACHE_TTL_MS = 30_000
const windowsPathRegistryFallback = new WindowsPathRegistryFallback(
  WINDOWS_PATH_REGISTRY_KEYS.length
)

type PersistedWindowsPathSnapshot = { segments: string[]; missingKeys: ReadonlySet<string> }
const EMPTY_MISSING_KEYS: ReadonlySet<string> = new Set()
const EMPTY_SNAPSHOT: PersistedWindowsPathSnapshot = {
  segments: [],
  missingKeys: EMPTY_MISSING_KEYS
}
let persistedWindowsPathCache: (PersistedWindowsPathSnapshot & { readAt: number }) | undefined
let pendingPersistedWindowsPathRefresh: Promise<PersistedWindowsPathSnapshot> | undefined
let pendingPersistedWindowsPathRefreshStartedAt = 0
let persistedWindowsPathCacheGeneration = 0
let persistedWindowsPathReadSequence = 0
let persistedWindowsPathCommittedSequence = 0

function fresh(options: ReadWindowsPathOptions, now: number): boolean {
  return (
    !options.forceRefresh &&
    !!persistedWindowsPathCache &&
    now - persistedWindowsPathCache.readAt < PERSISTED_WINDOWS_PATH_CACHE_TTL_MS
  )
}

function production({ execFile, execFileSync, env, platform }: ReadWindowsPathOptions): boolean {
  return !execFile && !execFileSync && !env && !platform
}

function cachedSnapshot(): PersistedWindowsPathSnapshot {
  return persistedWindowsPathCache
    ? {
        segments: [...persistedWindowsPathCache.segments],
        missingKeys: persistedWindowsPathCache.missingKeys
      }
    : EMPTY_SNAPSHOT
}

function commitRawReads(
  reads: RegistryPathRead[],
  readSequence: number
): string[] | null | undefined {
  if (readSequence < persistedWindowsPathCommittedSequence) {
    // An older async read must not overwrite a newer synchronous refresh.
    return null
  }
  persistedWindowsPathCommittedSequence = readSequence
  return windowsPathRegistryFallback.commitReads(reads)
}

function commitSnapshot(
  snapshot: PersistedWindowsPathSnapshot,
  readSequence: number
): PersistedWindowsPathSnapshot {
  if (readSequence < persistedWindowsPathCommittedSequence) {
    return cachedSnapshot()
  }
  persistedWindowsPathCommittedSequence = readSequence
  persistedWindowsPathCache = {
    readAt: Date.now(),
    segments: [...snapshot.segments],
    missingKeys: snapshot.missingKeys
  }
  return { segments: [...snapshot.segments], missingKeys: snapshot.missingKeys }
}

export function readPersistedWindowsPathSegments(options: ReadWindowsPathOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return []
  }

  const useProductionCache = production(options)
  const now = Date.now()
  if (useProductionCache && fresh(options, now)) {
    return cachedPersistedWindowsPathSegments()
  }

  if (windowsDiscovery && useProductionCache) {
    void readPersistedWindowsPathSegmentsAsync(options)
    return cachedPersistedWindowsPathSegments()
  }

  if (!options.forceRefresh && useProductionCache && pendingPersistedWindowsPathRefresh) {
    // Synchronous PTY construction uses stale cache instead of blocking main on a duplicate registry read.
    return persistedWindowsPathCache ? [...persistedWindowsPathCache.segments] : []
  }

  const env = options.env ?? process.env
  const pathDelimiter = ';'
  const readSequence = useProductionCache ? ++persistedWindowsPathReadSequence : 0
  const reads = options.execFileSync
    ? readRegExePathsSync(options.execFileSync, env, pathDelimiter)
    : // Never fork synchronous reg.exe on the PTY hot path; async refresh fills the cache.
      (readNativeRegistryPaths(env, pathDelimiter) ?? FAILED_REGISTRY_READS)
  const segments = reads.flatMap((read) => read.segments)
  if (!useProductionCache) {
    return segments
  }

  // Short TTL shares native registry reads across terminal bursts while picking up new CLIs.
  const raw = commitRawReads(reads, readSequence)
  if (raw === null) {
    return cachedPersistedWindowsPathSegments()
  }
  return commitSnapshot({ segments: raw ?? [], missingKeys: EMPTY_MISSING_KEYS }, readSequence)
    .segments
}

async function readPersistedWindowsPathSnapshotAsync(
  options: ReadWindowsPathOptions = {}
): Promise<PersistedWindowsPathSnapshot> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return EMPTY_SNAPSHOT
  }
  const useProductionCache = production(options)
  const now = Date.now()
  if (useProductionCache && fresh(options, now)) {
    return cachedSnapshot()
  }
  if (
    useProductionCache &&
    pendingPersistedWindowsPathRefresh &&
    pendingPersistedWindowsPathRefreshStartedAt >= (options.startedAfter ?? -Infinity)
  ) {
    const pending = await pendingPersistedWindowsPathRefresh
    return { segments: [...pending.segments], missingKeys: pending.missingKeys }
  }
  const env = options.env ?? process.env
  const pathDelimiter = ';'
  const cacheGeneration = persistedWindowsPathCacheGeneration
  const readSequence = useProductionCache ? ++persistedWindowsPathReadSequence : 0
  const refresh = (
    options.execFile
      ? readRegExePathsAsync(execFileRegQuery(options.execFile), env, pathDelimiter)
      : windowsDiscovery && useProductionCache
        ? windowsDiscovery.query({ kind: 'registry' }).then(
            (result) => (result.kind === 'registry' ? result.reads : FAILED_REGISTRY_READS),
            () => FAILED_REGISTRY_READS
          )
        : readRegistryHives(env, pathDelimiter)
  ).then(async (rawReads) => {
    if (!useProductionCache) {
      return pruneOversizedWindowsPathSegments(
        rawReads.flatMap((read) => read.segments),
        env
      )
    }
    if (cacheGeneration !== persistedWindowsPathCacheGeneration) {
      // Retry snapshots invalidated while registry queries were running.
      return readPersistedWindowsPathSnapshotAsync()
    }
    // Commit unpruned hive reads to fallback so temporary ENOENTs cannot poison recovery.
    const raw = commitRawReads(rawReads, readSequence)
    if (raw === null) {
      return cachedSnapshot()
    }
    const pruned = await pruneOversizedWindowsPathSegments(raw ?? [], env)
    if (cacheGeneration !== persistedWindowsPathCacheGeneration) {
      return readPersistedWindowsPathSnapshotAsync()
    }
    return commitSnapshot(pruned, readSequence)
  })
  if (!useProductionCache) {
    return refresh
  }
  pendingPersistedWindowsPathRefresh = refresh
  pendingPersistedWindowsPathRefreshStartedAt = now
  try {
    const resolved = await refresh
    return { segments: [...resolved.segments], missingKeys: resolved.missingKeys }
  } finally {
    if (pendingPersistedWindowsPathRefresh === refresh) {
      pendingPersistedWindowsPathRefresh = undefined
    }
  }
}

export async function readPersistedWindowsPathSegmentsAsync(
  options: ReadWindowsPathOptions = {}
): Promise<string[]> {
  return (await readPersistedWindowsPathSnapshotAsync(options)).segments
}

export function invalidatePersistedWindowsPathCache(): void {
  persistedWindowsPathCacheGeneration += 1
  persistedWindowsPathCache = undefined
  pendingPersistedWindowsPathRefresh = undefined
}

/** The last committed registry PATH; reading it never starts or waits for a refresh. */
export function cachedPersistedWindowsPathSegments(): string[] {
  return persistedWindowsPathCache ? [...persistedWindowsPathCache.segments] : []
}

/** Confirmed-missing keys pruned from the last cached registry PATH snapshot. */
export function cachedPrunedWindowsPathMissingKeys(): ReadonlySet<string> {
  return persistedWindowsPathCache?.missingKeys ?? EMPTY_MISSING_KEYS
}

/** Whether a persisted Windows registry PATH snapshot is currently cached in memory. */
export function hasCachedPersistedWindowsPath(): boolean {
  return persistedWindowsPathCache !== undefined
}

export function mergePersistedWindowsPath(
  env: NodeJS.ProcessEnv,
  options: ReadWindowsPathOptions = {}
): void {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return
  }

  const sourceEnv = options.env ?? process.env
  // Why: append-only merging lets stale entries shadow newly installed executables.
  mergeWindowsPathSegments(
    env,
    readPersistedWindowsPathSegments(options),
    platform,
    sourceEnv,
    production(options) ? cachedPrunedWindowsPathMissingKeys() : undefined,
    options.excludedShimDirs
  )
}

export async function mergePersistedWindowsPathAsync(
  env: NodeJS.ProcessEnv,
  options: ReadWindowsPathOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return
  }
  const sourceEnv = options.env ?? process.env
  const { segments, missingKeys } = await readPersistedWindowsPathSnapshotAsync(options)
  mergeWindowsPathSegments(
    env,
    segments,
    platform,
    sourceEnv,
    missingKeys,
    options.excludedShimDirs
  )
}
