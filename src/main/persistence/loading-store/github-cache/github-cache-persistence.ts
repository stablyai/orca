import type { StoreRuntimeState } from '../store-runtime-state'
import {
  GITHUB_CACHE_BARRIER_BUSY_TIMEOUT_MS,
  GITHUB_CACHE_ROUTINE_BUSY_TIMEOUT_MS,
  githubCacheRowsOf,
  openGitHubCacheRows,
  writeGitHubCacheDatabase
} from './github-cache-database'
import {
  GitHubCacheWriteError,
  githubCacheWriterRetired,
  writeGitHubCacheRowsOffMain
} from './github-cache-writer-client'
import {
  classifyRowCacheFailure,
  nextRetryDelayMs
} from '../../../sqlite/row-cache/row-cache-failure'

type GitHubCachePersistenceRuntime = Pick<
  StoreRuntimeState,
  | 'dataFile'
  | 'githubCacheDirty'
  | 'githubCacheLegacyFileHash'
  | 'githubCachePersistenceDisabled'
  | 'githubCachePersistedAt'
  | 'githubCachePersistTimer'
  | 'githubCacheRetryDelayMs'
  | 'githubCacheRows'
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

// Routine saves commit on a worker thread: opening the cache (its WAL pragma) and committing can
// stall main for seconds on a loaded disk (#60825). One save per runtime is in flight at a time.
let writeRowsOffMain = writeGitHubCacheRowsOffMain
let writerRetired = githubCacheWriterRetired
// Keyed by the store runtime that owns the save.
type GitHubCacheWriteOwner = Pick<StoreRuntimeState, 'githubCacheRows'>
const inFlightWrites = new WeakMap<GitHubCacheWriteOwner, Promise<void>>()

/** Resolves once the routine save in flight (if any) has finished; it never rejects. */
export function drainGithubCacheWrites(runtime: GitHubCacheWriteOwner): Promise<void> {
  return inFlightWrites.get(runtime) ?? Promise.resolve()
}

/**
 * `routine` saves wait for the interval (or a pending retry) and never run while maintenance,
 * finalization or a freeze owns the profile. `barrier` is an admitted maintenance or final flush:
 * it saves now. Barriers are best-effort for this disposable cache: a failure (such as another
 * writer's lock) is logged and retried later rather than failing quit or a profile switch, and
 * the cost is stale sidebar facts until the first poll after restart.
 */
export function persistGithubCache(
  runtime: GitHubCachePersistenceRuntime,
  mode: 'routine' | 'barrier'
): void {
  if (!runtime.githubCacheDirty || runtime.githubCachePersistenceDisabled) {
    // The final flush fences quit without suspending; it must not leave the routine handle open.
    if (isFenced(runtime)) {
      closeGithubCacheRows(runtime)
    }
    return
  }
  if (mode === 'barrier') {
    writeGithubCacheNow(runtime)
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

type GitHubCacheSuspension = Pick<StoreRuntimeState, 'githubCachePersistTimer' | 'githubCacheRows'>

/** Maintenance, freeze or quit owns the profile; resume (if any) rearms through persistGithubCache. */
export function suspendGithubCachePersistence(runtime: GitHubCacheSuspension): void {
  clearGithubCacheTimer(runtime)
  closeGithubCacheRows(runtime)
}

function clearGithubCacheTimer(runtime: GitHubCacheSuspension): void {
  if (runtime.githubCachePersistTimer !== null) {
    clearTimeout(runtime.githubCachePersistTimer)
    runtime.githubCachePersistTimer = null
  }
}

/** No handle may outlive the profile's ownership: maintenance and quit can move or remove it. */
function closeGithubCacheRows(runtime: GitHubCacheSuspension): void {
  runtime.githubCacheRows?.close()
  runtime.githubCacheRows = null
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
      persistGithubCache(runtime, 'routine')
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
function writeGithubCacheOffMain(runtime: GitHubCachePersistenceRuntime): void {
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
    busyTimeoutMs: GITHUB_CACHE_ROUTINE_BUSY_TIMEOUT_MS,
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
          persistGithubCache(runtime, 'routine')
        }
      }
    })
  inFlightWrites.set(runtime, write)
}

/** A failed routine save stays dirty and backs off; a busy lock is expected, so it stays quiet. */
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

/** Barriers (an admitted maintenance or final flush) still save synchronously, after draining. */
function writeGithubCacheNow(runtime: GitHubCachePersistenceRuntime): void {
  clearGithubCacheTimer(runtime)
  // Kept open for later barriers; fenced barriers close it below.
  runtime.githubCacheRows ??= openGitHubCacheRows(runtime.dataFile)
  try {
    // Synchronous: no later mutation can interleave, so the cache is clean once this returns.
    writeGitHubCacheDatabase(runtime.githubCacheRows, runtime.state.githubCache, {
      busyTimeoutMs: GITHUB_CACHE_BARRIER_BUSY_TIMEOUT_MS,
      importedLegacyFileHash: runtime.githubCacheLegacyFileHash
    })
    runtime.githubCacheDirty = false
    runtime.githubCacheLegacyFileHash = null
    runtime.githubCachePersistedAt = Date.now()
    runtime.githubCacheRetryDelayMs = 0
  } catch (error) {
    // Another connection holds the lock (or the disk refused): back off rather than block.
    const delay = nextRetryDelayMs(runtime.githubCacheRetryDelayMs, {
      minMs: GITHUB_CACHE_FIRST_RETRY_MS,
      maxMs: GITHUB_CACHE_PERSIST_INTERVAL_MS
    })
    runtime.githubCacheRetryDelayMs = delay
    armGithubCacheTimer(runtime, delay, 'retry')
    if (classifyRowCacheFailure(error) !== 'busy') {
      // A replaced file or I/O error may live in this handle; the retry reopens.
      closeGithubCacheRows(runtime)
      console.warn('[persistence] Failed to write github cache snapshot:', error)
    }
  } finally {
    // Fenced barriers (maintenance, quit) may move or remove the profile; others keep the handle.
    if (isFenced(runtime)) {
      closeGithubCacheRows(runtime)
    }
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
