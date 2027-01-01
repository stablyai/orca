import type {
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerFullRefreshSettlement } from './file-explorer-coverage-debt'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { createSubtreeMatcher } from './file-explorer-watcher-reconcile'

type FileExplorerWatchRefreshScheduler = {
  /** True when the request starts a new queued full refresh. */
  requestFullRefresh: () => boolean
  /** `grouped` dirs of one wave are read together, after its other dirs. */
  requestDirRefresh: (dirPath: string, grouped?: boolean) => void
  /** Drops dir reads under these roots that are queued or waiting in a running wave. */
  cancelSubtrees: (roots: ReadonlySet<string>) => void
  /** Halts queued or in-flight waves without disposing; true when work was interrupted. */
  pause: () => boolean
  /** True when cancellation discarded a received refresh or interrupted one in flight. */
  cancel: () => boolean
}

type CreateFileExplorerWatchRefreshSchedulerParams = {
  refreshTree: (options: { canStartRead: () => boolean }) => Promise<FileExplorerTreeRefreshOutcome>
  refreshDir: (dirPath: string) => Promise<void>
  refreshDirGroup: UseFileExplorerTreeResult['refreshDirGroup']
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
  refreshDirGroup,
  isCoveredByFullRefresh,
  dirConcurrency,
  getLoadSession,
  isAdmissible,
  getWaveToken,
  onFullRefreshSettled
}: CreateFileExplorerWatchRefreshSchedulerParams): FileExplorerWatchRefreshScheduler {
  let pendingFull = false
  let pendingSession: number | null = null
  const pendingDirs = new Map<string, { dirPath: string; grouped: boolean }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let disposed = false
  let pauseEpoch = 0
  let activeWaveWaitingDirs: Set<string> | null = null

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
    const requests = Array.from(pendingDirs.values())
    const waitingDirs = new Set(requests.map(({ dirPath }) => dirPath))
    const drainedSession = pendingSession
    pendingFull = false
    pendingDirs.clear()
    pendingSession = null
    if (drainedSession === null) {
      return
    }
    const waveSession = drainedSession
    const wavePauseEpoch = pauseEpoch
    const waveToken = getWaveToken()
    // One fence for every read this wave starts: same session and pause epoch, not disposed, tree still owned.
    const canStartRead = (): boolean =>
      !disposed &&
      pauseEpoch === wavePauseEpoch &&
      getLoadSession() === waveSession &&
      isAdmissible()
    if (!canStartRead()) {
      if (full) {
        onFullRefreshSettled('dropped', waveSession, false, waveToken)
      }
      return
    }

    activeWaveWaitingDirs = waitingDirs
    const started = (async () => {
      // Snapshot coverage before refreshTree reads the live expanded set; later expansions still need pending reads.
      const covered = full ? Array.from(waitingDirs).filter(isCoveredByFullRefresh) : []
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
      if (outcome === 'root-unreadable') {
        return
      }
      if (outcome === 'refreshed' || outcome === 'partial') {
        for (const dirPath of covered) {
          waitingDirs.delete(dirPath)
        }
      }
      // Stop queued reads on dispose before live refreshDir refs bind them to another worktree.
      await forEachWithConcurrency(
        requests.filter(({ grouped }) => !grouped),
        dirConcurrency,
        ({ dirPath }) =>
          waitingDirs.delete(dirPath) && canStartRead() ? refreshDir(dirPath) : Promise.resolve()
      )
      // Only grouped dirs still wait here, less any that a deletion or the full refresh dropped.
      const group = Array.from(waitingDirs)
      waitingDirs.clear()
      if (group.length > 0 && canStartRead()) {
        await refreshDirGroup(group, canStartRead)
      }
    })()
    inFlight = started
    void started
      .catch(() => {
        // Refresh failures are transient; the next watcher event retries.
      })
      .finally(() => {
        if (inFlight === started) {
          inFlight = null
          waitingDirs.clear()
          activeWaveWaitingDirs = null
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

  function clearPending(): boolean {
    const hadWork = pendingFull || pendingDirs.size > 0 || timer !== null || inFlight !== null
    // A queued full wave that never starts still settles once; a running one settles in its finally.
    const droppedFullSession = pendingFull ? pendingSession : null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingFull = false
    pendingDirs.clear()
    pendingSession = null
    activeWaveWaitingDirs?.clear()
    if (droppedFullSession !== null) {
      onFullRefreshSettled('dropped', droppedFullSession, false, getWaveToken())
    }
    return hadWork
  }

  return {
    requestFullRefresh: () => {
      if (!admit()) {
        return false
      }
      // Preserve pending reads for collapsed cached dirs, which full refresh does not cover.
      const newlyQueued = !pendingFull
      pendingFull = true
      arm()
      return newlyQueued
    },
    cancelSubtrees: (roots) => {
      if (roots.size === 0) {
        return
      }
      const matches = createSubtreeMatcher(roots)
      for (const [key, { dirPath }] of pendingDirs) {
        if (matches(dirPath)) {
          pendingDirs.delete(key)
        }
      }
      if (activeWaveWaitingDirs) {
        for (const dirPath of activeWaveWaitingDirs) {
          if (matches(dirPath)) {
            activeWaveWaitingDirs.delete(dirPath)
          }
        }
      }
    },
    requestDirRefresh: (dirPath, grouped = false) => {
      if (!admit()) {
        return
      }
      pendingDirs.set(normalizeRuntimePathForComparison(dirPath), { dirPath, grouped })
      arm()
    },
    pause: () => {
      pauseEpoch++
      return clearPending()
    },
    cancel: () => {
      disposed = true
      return clearPending()
    }
  }
}
