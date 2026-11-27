import type { FileExplorerTreeRefreshOutcome } from '../tree/file-explorer-types'
import type { FileExplorerFullRefreshSettlement } from './file-explorer-coverage-debt'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { forEachWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import { createSubtreeMatcher } from './file-explorer-watcher-reconcile'

export type FileExplorerWatchRefreshScheduler = {
  requestFullRefresh: () => void
  requestDirRefresh: (dirPath: string) => void
  /** Drops dir reads under these roots that are queued or waiting in a running wave. */
  cancelSubtrees: (roots: ReadonlySet<string>) => void
  /** True when cancellation discarded a received refresh or interrupted one in flight. */
  cancel: () => boolean
}

export type CreateFileExplorerWatchRefreshSchedulerParams = {
  refreshTree: (options: { canStartRead: () => boolean }) => Promise<FileExplorerTreeRefreshOutcome>
  refreshDir: (dirPath: string) => Promise<void>
  /** Dirs a full tree refresh already re-reads; the scheduler has no view of `expanded`. */
  isCoveredByFullRefresh: (dirPath: string) => boolean
  dirConcurrency: number
  /** The tree's load session; a request made in an older session never starts a read. */
  getLoadSession: () => number
  /** Whether the caller still owns the tree this scheduler reads into. */
  isAdmissible: () => boolean
  /** Ordering token taken as a full wave starts and passed back when it settles. */
  getWaveToken: () => number
  /** Once per full refresh that was requested: settled, thrown ('dropped') or never started. */
  onFullRefreshSettled: (
    outcome: FileExplorerFullRefreshSettlement,
    session: number,
    admissible: boolean,
    waveToken: number
  ) => void
}

/** Coalesce pre-batched watch events next tick, serializing refresh waves to avoid repeated SSH round trips; producers own debounce. */
export function createFileExplorerWatchRefreshScheduler({
  refreshTree,
  refreshDir,
  isCoveredByFullRefresh,
  dirConcurrency,
  getLoadSession,
  isAdmissible,
  getWaveToken,
  onFullRefreshSettled
}: CreateFileExplorerWatchRefreshSchedulerParams): FileExplorerWatchRefreshScheduler {
  let pendingFull = false
  let pendingSession: number | null = null
  const pendingDirs = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let disposed = false
  // Cancellations made while a wave runs; its drained dirs check them just before reading.
  let fenceSeq = 0
  const fences: { seq: number; matches: (dirPath: string) => boolean }[] = []

  function arm(): void {
    if (timer !== null) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      // Let the in-flight settle handler rearm pending work rather than race another wave.
      if (inFlight === null) {
        run()
      }
    }, 0)
  }

  function run(): void {
    const full = pendingFull
    const dirs = Array.from(pendingDirs.values())
    const drainedSession = pendingSession
    pendingFull = false
    pendingDirs.clear()
    pendingSession = null
    if (drainedSession === null) {
      return
    }
    const waveSession = drainedSession
    const waveToken = getWaveToken()
    const drainedAt = fenceSeq
    const isFenced = (dirPath: string): boolean =>
      fences.some((fence) => fence.seq > drainedAt && fence.matches(dirPath))
    // One fence for every read this wave starts: same session, not disposed, tree still owned.
    const canStartRead = (): boolean =>
      !disposed && getLoadSession() === waveSession && isAdmissible()
    if (!canStartRead()) {
      if (full) {
        onFullRefreshSettled('dropped', waveSession, false, waveToken)
      }
      return
    }

    const started = (async () => {
      // Snapshot coverage before refreshTree reads the live expanded set; later expansions still need pending reads.
      const covered = full ? new Set(dirs.filter(isCoveredByFullRefresh)) : null
      let outcome: FileExplorerTreeRefreshOutcome | null = null
      if (full) {
        let settlement: FileExplorerFullRefreshSettlement = 'dropped'
        try {
          outcome = await refreshTree({ canStartRead })
          settlement = outcome
        } finally {
          onFullRefreshSettled(settlement, waveSession, canStartRead(), waveToken)
        }
      }
      // Retry covered dirs after supersession, but drop them after root transport failure to avoid dead timeouts blocking recovery.
      const outstanding =
        outcome === 'root-unreadable'
          ? []
          : covered && outcome === 'refreshed'
            ? dirs.filter((dirPath) => !covered.has(dirPath))
            : dirs
      // Stop queued reads on dispose before live refreshDir refs bind them to another worktree.
      await forEachWithConcurrency(outstanding, dirConcurrency, (dirPath) =>
        canStartRead() && !isFenced(dirPath) ? refreshDir(dirPath) : Promise.resolve()
      )
    })()
    inFlight = started
    void started
      .catch(() => {
        // Refresh failures are transient; the next watcher event retries.
      })
      .finally(() => {
        if (inFlight === started) {
          inFlight = null
          fences.length = 0
        }
        if (!disposed && (pendingFull || pendingDirs.size > 0)) {
          arm()
        }
      })
  }

  /** False after cancel(); a session change drops work requested for the older session. */
  function admit(): boolean {
    if (disposed) {
      return false
    }
    const session = getLoadSession()
    if (pendingSession !== null && pendingSession !== session) {
      const droppedFull = pendingFull
      const droppedSession = pendingSession
      pendingFull = false
      pendingDirs.clear()
      if (droppedFull) {
        onFullRefreshSettled('dropped', droppedSession, false, getWaveToken())
      }
    }
    pendingSession = session
    return true
  }

  return {
    requestFullRefresh: () => {
      if (!admit()) {
        return
      }
      // Preserve pending reads for collapsed cached dirs, which full refresh does not cover.
      pendingFull = true
      arm()
    },
    cancelSubtrees: (roots) => {
      if (roots.size === 0) {
        return
      }
      const matches = createSubtreeMatcher(roots)
      for (const [key, dirPath] of pendingDirs) {
        if (matches(dirPath)) {
          pendingDirs.delete(key)
        }
      }
      if (inFlight !== null) {
        fences.push({ seq: ++fenceSeq, matches })
      }
    },
    requestDirRefresh: (dirPath: string) => {
      if (!admit()) {
        return
      }
      pendingDirs.set(normalizeRuntimePathForComparison(dirPath), dirPath)
      arm()
    },
    cancel: () => {
      const discardedWork =
        pendingFull || pendingDirs.size > 0 || timer !== null || inFlight !== null
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pendingFull = false
      pendingDirs.clear()
      pendingSession = null
      return discardedWork
    }
  }
}
