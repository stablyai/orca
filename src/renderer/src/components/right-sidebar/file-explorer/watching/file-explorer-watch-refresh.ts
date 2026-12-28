import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { getFileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-operation-owner'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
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
    | 'refreshDirGroupRef'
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
    refreshDirGroupRef,
    displayRootPathRef
  } = refs
  // Share one scheduler across transports and scope its lifetime to this worktree so navigation cannot refresh an old root.
  const owner = getFileExplorerOperationOwner(currentWorktreeId)
  const isEffectivelyStoredExpanded = (dirPath: string): boolean =>
    storedExpandedRef.current.has(dirPath) && !purgedStoredExpandedKeysRef.current.has(dirPath)
  const skipExpandedDir = (dirPath: string): boolean =>
    purgedStoredExpandedKeysRef.current.has(dirPath) ||
    (suppressedDerivedDisplayRootRef.current?.path === dirPath &&
      !isEffectivelyStoredExpanded(dirPath))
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
    refreshDirGroup: (dirPaths, canStartRead) => refreshDirGroupRef.current(dirPaths, canStartRead),
    // Expanded paths must exactly match resolved cache keys or full refresh may falsely claim coverage; normalize only the root.
    isCoveredByFullRefresh: (dirPath) =>
      normalizeRuntimePathForComparison(dirPath) ===
        normalizeRuntimePathForComparison(currentWorktreePath) ||
      ((isEffectivelyStoredExpanded(dirPath) || displayRootPathRef.current === dirPath) &&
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
    const suppression = suppressedDerivedDisplayRootRef.current
    if (newlyQueued && suppression?.coalescing === false) {
      suppressedDerivedDisplayRootRef.current = null
    }
    // A queued deletion wave, or stale stored expansion, can still skip the displayed directory.
    // A separate read of that exact dir is enough to preserve the recovery signal.
    const displayRoot = displayRootPathRef.current
    if (recoverJoined && displayRoot && skipExpandedDir(displayRoot)) {
      scheduler.requestDirRefresh(displayRoot)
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
