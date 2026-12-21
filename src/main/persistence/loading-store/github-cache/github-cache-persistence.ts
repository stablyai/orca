import type { StoreRuntimeState } from '../store-runtime-state'
import {
  GITHUB_CACHE_BARRIER_BUSY_TIMEOUT_MS,
  GITHUB_CACHE_ROUTINE_BUSY_TIMEOUT_MS,
  githubCacheRowsOf
} from './github-cache-database'
import {
  GitHubCacheWriteError,
  githubCacheWriterRetired,
  writeGitHubCacheRowsOffMain
} from './github-cache-writer-client'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'

type GitHubCachePersistenceRuntime = Pick<
  StoreRuntimeState,
  | 'dataFile'
  | 'githubCacheDirty'
  | 'githubCacheLegacyFileHash'
  | 'githubCachePersistenceDisabled'
  | 'githubCachePersistedAt'
  | 'githubCachePersistTimer'
  | 'githubCacheRetryDelayMs'
  | 'profileMaintenancePending'
  | 'quitFlushStarted'
  | 'state'
  | 'writesFrozen'
>

/**
 * The cache only seeds next launch's sidebar before the first poll, so routine saves wait this
 * long; quit and explicit flush barriers save at once. A crash loses at most this much churn,
 * which the next poll refetches.
 */
const GITHUB_CACHE_PERSIST_INTERVAL_MS = 3 * 60_000
const GITHUB_CACHE_FIRST_RETRY_MS = 5_000

// Every save commits on a worker thread: opening the cache (its WAL pragma) and committing can
// stall main for seconds on a loaded disk (#60825). Main never holds a connection, so it never
// re-reads the table after a save. One save per runtime is in flight at a time.
let writeRowsOffMain = writeGitHubCacheRowsOffMain
let writerRetired = githubCacheWriterRetired
// Keyed by the store runtime that owns the save.
type GitHubCacheWriteOwner = Pick<StoreRuntimeState, 'githubCachePersistTimer'>
const inFlightWrites = new WeakMap<GitHubCacheWriteOwner, Promise<void>>()

/** Resolves once the save in flight (if any) has finished; rejects only if waiting for a failed writer to exit fails. */
export function drainGithubCacheWrites(runtime: GitHubCacheWriteOwner): Promise<void> {
  return inFlightWrites.get(runtime) ?? Promise.resolve()
}

/**
 * Routine saves wait for the interval (or a pending retry) and never run while maintenance,
 * finalization or a freeze owns the profile; explicit and final flushes use saveGithubCacheNow.
 */
export function persistGithubCache(runtime: GitHubCachePersistenceRuntime): void {
  if (!runtime.githubCacheDirty || runtime.githubCachePersistenceDisabled) {
    return
  }
  // An armed timer is the next save (the interval or a busy retry's backoff); a save in flight
  // re-applies the cadence when it ends.
  if (
    isFenced(runtime) ||
    runtime.githubCachePersistTimer !== null ||
    inFlightWrites.has(runtime)
  ) {
    return
  }
  const remaining = runtime.githubCachePersistedAt + GITHUB_CACHE_PERSIST_INTERVAL_MS - Date.now()
  if (remaining <= 0) {
    writeGithubCacheOffMain(runtime)
  } else {
    armGithubCacheTimer(runtime, remaining, 'interval')
  }
}

/**
 * Every exit that hands the profile off (quit, freeze, maintenance, fatal stop) calls this before
 * closing: it freezes profile writes, then waits out any cache save already started.
 * saveGithubCacheNow starts nothing once frozen, so no save holds the file after this resolves.
 * It never rejects, so callers always reach their close.
 */
export async function freezeAndDrainGithubCacheWrites(
  runtime: Pick<StoreRuntimeState, 'writesFrozen' | 'githubCachePersistTimer'>
): Promise<void> {
  runtime.writesFrozen = true
  await drainGithubCacheWrites(runtime).catch((error: unknown) => {
    console.warn('[persistence] GitHub cache drain failed before closing the profile:', error)
  })
}

/**
 * Explicit and final flushes save now, after any save in flight, and wait for the commit. They
 * are best-effort for this disposable cache: a failure (such as another writer's lock) is logged
 * and retried later rather than failing quit or a profile switch, and the cost is stale sidebar
 * facts until the first poll after restart.
 */
export async function saveGithubCacheNow(runtime: GitHubCachePersistenceRuntime): Promise<void> {
  // A routine save may start while an earlier one drains; wait until none is in flight.
  while (inFlightWrites.has(runtime)) {
    await drainGithubCacheWrites(runtime)
  }
  // Frozen: a fatal stop or freeze has drained and handed the profile off; nothing may follow it.
  if (runtime.writesFrozen || !runtime.githubCacheDirty || runtime.githubCachePersistenceDisabled) {
    return
  }
  writeGithubCacheOffMain(runtime, GITHUB_CACHE_BARRIER_BUSY_TIMEOUT_MS)
  await drainGithubCacheWrites(runtime)
}

type GitHubCacheSuspension = Pick<StoreRuntimeState, 'githubCachePersistTimer'>

/** Maintenance, freeze or quit owns the profile; resume (if any) rearms through persistGithubCache. */
export function suspendGithubCachePersistence(runtime: GitHubCacheSuspension): void {
  clearGithubCacheTimer(runtime)
}

function clearGithubCacheTimer(runtime: GitHubCacheSuspension): void {
  if (runtime.githubCachePersistTimer !== null) {
    clearTimeout(runtime.githubCachePersistTimer)
    runtime.githubCachePersistTimer = null
  }
}

/** `retry` saves at its own backoff deadline; `interval` re-applies the routine cadence. */
function armGithubCacheTimer(
  runtime: GitHubCachePersistenceRuntime,
  delayMs: number,
  kind: 'interval' | 'retry'
): void {
  runtime.githubCachePersistTimer = setTimeout(() => {
    runtime.githubCachePersistTimer = null
    if (kind === 'interval') {
      persistGithubCache(runtime)
    } else if (runtime.githubCacheDirty && !isFenced(runtime)) {
      writeGithubCacheOffMain(runtime)
    }
  }, delayMs)
  runtime.githubCachePersistTimer.unref?.()
}

function isFenced(runtime: GitHubCachePersistenceRuntime): boolean {
  return runtime.writesFrozen || runtime.profileMaintenancePending || runtime.quitFlushStarted
}

/** Snapshots the rows on main, then commits them on the writer thread. */
function writeGithubCacheOffMain(
  runtime: GitHubCachePersistenceRuntime,
  busyTimeoutMs = GITHUB_CACHE_ROUTINE_BUSY_TIMEOUT_MS
): void {
  clearGithubCacheTimer(runtime)
  const legacyFileHash = runtime.githubCacheLegacyFileHash
  let rows: ReturnType<typeof githubCacheRowsOf>
  try {
    rows = githubCacheRowsOf(runtime.state.githubCache)
  } catch (error) {
    // An entry that cannot serialize (a cycle, a BigInt) must not escape a timer; retry later.
    backOffGithubCacheSave(runtime, error)
    if (!isFenced(runtime)) {
      armGithubCacheTimer(runtime, runtime.githubCacheRetryDelayMs, 'retry')
    }
    return
  }
  // Cleared now: a change made while the worker commits marks it dirty again for the next save.
  runtime.githubCacheDirty = false
  const write = writeRowsOffMain(runtime.dataFile, rows, {
    busyTimeoutMs,
    importedLegacyFileHash: legacyFileHash
  })
    .then(
      () => {
        if (runtime.githubCacheLegacyFileHash === legacyFileHash) {
          runtime.githubCacheLegacyFileHash = null
        }
        runtime.githubCachePersistedAt = Date.now()
        runtime.githubCacheRetryDelayMs = 0
      },
      (error: unknown) => {
        backOffGithubCacheSave(runtime, error)
        // A timed-out or crashed writer may still hold the file; drains wait until it exits.
        return writerRetired()
      }
    )
    .finally(() => {
      inFlightWrites.delete(runtime)
      // A failure retries at its backoff; changes made meanwhile wait for the routine interval.
      if (
        runtime.githubCacheDirty &&
        !isFenced(runtime) &&
        runtime.githubCachePersistTimer === null
      ) {
        if (runtime.githubCacheRetryDelayMs > 0) {
          armGithubCacheTimer(runtime, runtime.githubCacheRetryDelayMs, 'retry')
        } else {
          persistGithubCache(runtime)
        }
      }
    })
  // Drains observe a rejection; with none waiting it must not surface as unhandled.
  write.catch(() => {})
  inFlightWrites.set(runtime, write)
}

/** A failed save stays dirty and backs off; a busy lock is expected, so it stays quiet. */
function backOffGithubCacheSave(runtime: GitHubCachePersistenceRuntime, error: unknown): void {
  runtime.githubCacheDirty = true
  runtime.githubCacheRetryDelayMs = nextRetryDelayMs(runtime.githubCacheRetryDelayMs, {
    minMs: GITHUB_CACHE_FIRST_RETRY_MS,
    maxMs: GITHUB_CACHE_PERSIST_INTERVAL_MS
  })
  if (!(error instanceof GitHubCacheWriteError && error.busy)) {
    console.warn('[persistence] Failed to write github cache snapshot:', error)
  }
}

export const _internals = {
  setOffMainWriterForTests(
    writer: typeof writeGitHubCacheRowsOffMain | null,
    retired: typeof githubCacheWriterRetired = githubCacheWriterRetired
  ): void {
    writeRowsOffMain = writer ?? writeGitHubCacheRowsOffMain
    writerRetired = retired
  }
}
