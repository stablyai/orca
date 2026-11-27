import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { getFileExplorerOperationOwner } from '../navigation/file-explorer-operation-owner'
import type { DirCache } from '../tree/file-explorer-types'
import { fileExplorerRefreshConcurrency } from './file-explorer-refresh-concurrency'
import type { FileExplorerCoverageDebtController } from './file-explorer-coverage-debt'
import type { WatchRefs } from './useFileExplorerWatch'
import { createFileExplorerWatchRefreshScheduler } from './file-explorer-watch-refresh-scheduler'

export function createFileExplorerWatchRefresh({
  currentWorktreeId,
  currentWorktreePath,
  getLoadSession,
  isAdmissible,
  debt,
  refs
}: {
  currentWorktreeId: string
  currentWorktreePath: string
  getLoadSession: () => number
  isAdmissible: () => boolean
  debt: FileExplorerCoverageDebtController
  refs: Pick<
    WatchRefs,
    | 'purgedCacheKeysRef'
    | 'dirCacheRef'
    | 'purgedStoredExpandedKeysRef'
    | 'suppressedDerivedDisplayRootRef'
    | 'storedExpandedRef'
    | 'refreshTreeRef'
    | 'refreshDirRef'
    | 'displayRootPathRef'
  >
}) {
  const {
    purgedCacheKeysRef,
    dirCacheRef,
    purgedStoredExpandedKeysRef,
    suppressedDerivedDisplayRootRef,
    storedExpandedRef,
    refreshTreeRef,
    refreshDirRef,
    displayRootPathRef
  } = refs
  // Share one scheduler across transports and scope its lifetime to this worktree so navigation cannot refresh an old root.
  const owner = getFileExplorerOperationOwner(currentWorktreeId)
  const skipExpandedDir = (dirPath: string): boolean =>
    purgedStoredExpandedKeysRef.current.has(dirPath) ||
    (suppressedDerivedDisplayRootRef.current?.path === dirPath &&
      !storedExpandedRef.current.has(dirPath))
  const scheduler = createFileExplorerWatchRefreshScheduler({
    // A full refresh that starts before the purge renders must not reread what it removed.
    refreshTree: (options) => {
      const suppression = suppressedDerivedDisplayRootRef.current
      return refreshTreeRef.current({ ...options, skipDir: skipExpandedDir }).finally(() => {
        if (suppressedDerivedDisplayRootRef.current === suppression) {
          suppressedDerivedDisplayRootRef.current = null
        }
      })
    },
    refreshDir: (dirPath) => refreshDirRef.current(dirPath),
    // Expanded paths must exactly match resolved cache keys or full refresh may falsely claim coverage; normalize only the root.
    isCoveredByFullRefresh: (dirPath) =>
      normalizeRuntimePathForComparison(dirPath) ===
        normalizeRuntimePathForComparison(currentWorktreePath) ||
      ((storedExpandedRef.current.has(dirPath) || displayRootPathRef.current === dirPath) &&
        !skipExpandedDir(dirPath)),
    dirConcurrency: fileExplorerRefreshConcurrency(owner),
    getLoadSession,
    isAdmissible: () => isAdmissible(),
    getWaveToken: debt.waveToken,
    onFullRefreshSettled: (outcome, session, admissible, waveToken) => {
      if (debt.settle(outcome, session, admissible, waveToken)) {
        requestFullRefresh()
      }
    }
  })
  function requestFullRefresh(recoverJoined = false): void {
    const newlyQueued = scheduler.requestFullRefresh()
    // Requests joining the deletion's queued wave share its suppression.
    const suppression = suppressedDerivedDisplayRootRef.current
    if (suppression?.coalescing === false) {
      if (newlyQueued) {
        suppressedDerivedDisplayRootRef.current = null
      } else if (recoverJoined && !storedExpandedRef.current.has(suppression.path)) {
        scheduler.requestDirRefresh(suppression.path)
      }
    }
  }
  /** The cache and expansion as of every purge applied so far, rendered or not. */
  const currentTreeView = (): { cache: Record<string, DirCache>; expanded: Set<string> } => {
    const purgedCacheKeys = purgedCacheKeysRef.current
    const purgedExpandedKeys = purgedStoredExpandedKeysRef.current
    return {
      cache: purgedCacheKeys.size
        ? Object.fromEntries(
            Object.entries(dirCacheRef.current).filter(([key]) => !purgedCacheKeys.has(key))
          )
        : dirCacheRef.current,
      expanded: purgedExpandedKeys.size
        ? new Set([...storedExpandedRef.current].filter((key) => !purgedExpandedKeys.has(key)))
        : storedExpandedRef.current
    }
  }

  return { scheduler, requestFullRefresh, currentTreeView }
}
