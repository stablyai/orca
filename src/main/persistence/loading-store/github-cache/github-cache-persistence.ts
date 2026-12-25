import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { ProfileWriteAdmission } from '../profile-writing/profile-write-admission'
import { observe } from '../profile-writing/profile-write-listeners'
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

/**
 * The cache only seeds next launch's sidebar before the first poll, so routine saves wait this
 * long; quit and explicit flush barriers save at once. A crash loses at most this much churn,
 * which the next poll refetches.
 */
const GITHUB_CACHE_PERSIST_INTERVAL_MS = 3 * 60_000
const GITHUB_CACHE_FIRST_RETRY_MS = 5_000

let writeRowsOffMain = writeGitHubCacheRowsOffMain
let writerRetired = githubCacheWriterRetired

/**
 * Saves the GitHub cache in its own file, apart from the profile.
 *
 * Every save commits on a worker thread: opening the cache (its WAL pragma) and committing can
 * stall main for seconds on a loaded disk (#60825). Main never holds a connection, so it never
 * re-reads the table after a save. One save per store is in flight at a time.
 */
export class GithubCachePersistence {
  private dirty = false
  private savedAt = Date.now()
  private timer: ReturnType<typeof setTimeout> | null = null
  private retryDelayMs = 0
  private inFlight: Promise<void> | null = null
  /** Fingerprint of a sidecar the loaded cache imported or supersedes; retired once rows commit. */
  private legacyFileHash: string | null = null
  /** The saved cache or an older build's sidecar was unreadable at load: save nothing this session. */
  private disabled = false
  private readonly writeListeners = new Set<() => void>()

  constructor(
    private readonly dataFile: string,
    private readonly admission: ProfileWriteAdmission,
    private readonly readCache: () => PersistedState['githubCache']
  ) {}

  /** What the load found: whether its cache still needs saving as rows, and what those rows replace. */
  adoptLoaded(loaded: {
    needsSave: boolean
    legacyFileHash: string | null
    unreadable: boolean
  }): void {
    this.dirty ||= loaded.needsSave
    this.legacyFileHash = loaded.legacyFileHash
    this.disabled = loaded.unreadable
  }

  onWritten(listener: () => void): () => void {
    return observe(this.writeListeners, listener)
  }

  /** The cache in memory was replaced. */
  recordWrite(): void {
    this.dirty = true
    this.save()
    for (const listener of this.writeListeners) {
      listener()
    }
  }

  /** Resolves once the save in flight (if any) has finished; rejects only if waiting for a failed writer to exit fails. */
  drain(): Promise<void> {
    return this.inFlight ?? Promise.resolve()
  }

  /**
   * Routine saves wait for the interval (or a pending retry) and never run while maintenance,
   * finalization or a freeze owns the profile; explicit and final flushes use saveNow.
   */
  save(): void {
    if (!this.dirty || this.disabled) {
      return
    }
    // An armed timer is the next save (the interval or a busy retry's backoff); a save in flight
    // re-applies the cadence when it ends.
    if (this.admission.isClosed || this.timer !== null || this.inFlight) {
      return
    }
    const remaining = this.savedAt + GITHUB_CACHE_PERSIST_INTERVAL_MS - Date.now()
    if (remaining <= 0) {
      this.writeOffMain()
    } else {
      this.arm(remaining, 'interval')
    }
  }

  /**
   * Every exit that hands the profile off (quit, freeze, maintenance, fatal stop) calls this before
   * closing: it freezes profile writes, then waits out any cache save already started.
   * saveNow starts nothing once frozen, so no save holds the file after this resolves.
   * It never rejects, so callers always reach their close.
   */
  async freezeAndDrain(): Promise<void> {
    this.admission.freeze()
    await this.drain().catch((error: unknown) => {
      console.warn('[persistence] GitHub cache drain failed before closing the profile:', error)
    })
  }

  /**
   * Explicit and final flushes save now, after any save in flight, and wait for the commit. They
   * are best-effort for this disposable cache: a failure (such as another writer's lock) is logged
   * and retried later rather than failing quit or a profile switch, and the cost is stale sidebar
   * facts until the first poll after restart.
   */
  async saveNow(): Promise<void> {
    // A routine save may start while an earlier one drains; wait until none is in flight.
    while (this.inFlight) {
      await this.drain()
    }
    // Frozen: a fatal stop or freeze has drained and handed the profile off; nothing may follow it.
    if (this.admission.writesFrozen || !this.dirty || this.disabled) {
      return
    }
    this.writeOffMain(GITHUB_CACHE_BARRIER_BUSY_TIMEOUT_MS)
    await this.drain()
  }

  /** Maintenance, freeze or quit owns the profile; resume (if any) rearms through save. */
  suspend(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** `retry` saves at its own backoff deadline; `interval` re-applies the routine cadence. */
  private arm(delayMs: number, kind: 'interval' | 'retry'): void {
    this.timer = setTimeout(() => {
      this.timer = null
      if (kind === 'interval') {
        this.save()
      } else if (this.dirty && !this.admission.isClosed) {
        this.writeOffMain()
      }
    }, delayMs)
    this.timer.unref?.()
  }

  /** Snapshots the rows on main, then commits them on the writer thread. */
  private writeOffMain(busyTimeoutMs = GITHUB_CACHE_ROUTINE_BUSY_TIMEOUT_MS): void {
    this.suspend()
    const { legacyFileHash } = this
    let rows: ReturnType<typeof githubCacheRowsOf>
    try {
      rows = githubCacheRowsOf(this.readCache())
    } catch (error) {
      // An entry that cannot serialize (a cycle, a BigInt) must not escape a timer; retry later.
      this.backOff(error)
      if (!this.admission.isClosed) {
        this.arm(this.retryDelayMs, 'retry')
      }
      return
    }
    // Cleared now: a change made while the worker commits marks it dirty again for the next save.
    this.dirty = false
    const write = writeRowsOffMain(this.dataFile, rows, {
      busyTimeoutMs,
      importedLegacyFileHash: legacyFileHash
    })
      .then(
        () => {
          if (this.legacyFileHash === legacyFileHash) {
            this.legacyFileHash = null
          }
          this.savedAt = Date.now()
          this.retryDelayMs = 0
        },
        (error: unknown) => {
          this.backOff(error)
          // A timed-out or crashed writer may still hold the file; drains wait until it exits.
          return writerRetired()
        }
      )
      .finally(() => {
        this.inFlight = null
        // A failure retries at its backoff; changes made meanwhile wait for the routine interval.
        if (this.dirty && !this.admission.isClosed && this.timer === null) {
          if (this.retryDelayMs > 0) {
            this.arm(this.retryDelayMs, 'retry')
          } else {
            this.save()
          }
        }
      })
    // Drains observe a rejection; with none waiting it must not surface as unhandled.
    write.catch(() => {})
    this.inFlight = write
  }

  /** A failed save stays dirty and backs off; a busy lock is expected, so it stays quiet. */
  private backOff(error: unknown): void {
    this.dirty = true
    this.retryDelayMs = nextRetryDelayMs(this.retryDelayMs, {
      minMs: GITHUB_CACHE_FIRST_RETRY_MS,
      maxMs: GITHUB_CACHE_PERSIST_INTERVAL_MS
    })
    if (!(error instanceof GitHubCacheWriteError && error.busy)) {
      console.warn('[persistence] Failed to write github cache snapshot:', error)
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
