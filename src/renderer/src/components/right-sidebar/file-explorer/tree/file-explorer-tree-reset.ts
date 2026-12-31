import type { RefObject, Dispatch, SetStateAction } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  DirCache,
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import {
  fileExplorerTreeOwner,
  switchFileExplorerTree,
  type FileExplorerTreeOwner
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import type { FileExplorerListedWorkspace } from './use-file-explorer-shown-listings'
import {
  EMPTY_FILE_EXPLORER_LOADING_DIRS,
  type FileExplorerLoadingDirsUpdater
} from './file-explorer-dir-load-state'

export function resetFileExplorerTree({
  activeWorktreeId,
  worktreePath,
  hostId,
  options,
  dirLoadTracker,
  dirCacheRef,
  treeOwnerRef,
  staleDirsRef,
  refreshGenerationRef,
  restoreVerificationRef,
  restoreSettledListenersRef,
  setDirCache,
  setSourceWorkspaceId,
  setListedFor,
  setRootError,
  loadDir,
  refreshTree,
  updateLoadingDirPaths
}: Pick<UseFileExplorerTreeResult, 'loadDir' | 'refreshTree'> & {
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  hostId?: ExecutionHostId
  options?: { wakeWslDistro?: boolean }
  dirLoadTracker: FileExplorerDirLoadTracker
  dirCacheRef: RefObject<Record<string, DirCache>>
  treeOwnerRef: RefObject<FileExplorerTreeOwner | null>
  staleDirsRef: RefObject<Map<string, symbol>>
  refreshGenerationRef: RefObject<number>
  restoreVerificationRef: RefObject<{ session: number; settled: boolean } | null>
  restoreSettledListenersRef: RefObject<Set<() => void>>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  setSourceWorkspaceId: (id: string | null) => void
  setListedFor: (workspace: FileExplorerListedWorkspace) => void
  setRootError: (message: string | null) => void
  updateLoadingDirPaths: FileExplorerLoadingDirsUpdater
}): void {
  refreshGenerationRef.current++
  // Reset tokens so previous-worktree responses cannot repopulate the cleared tree.
  dirLoadTracker.reset()
  staleDirsRef.current.clear()
  const owner = fileExplorerTreeOwner(activeWorktreeId, worktreePath, undefined, hostId)
  // A same-workspace reset (setting change, error retry) finds no snapshot and lists afresh.
  const snapshot = switchFileExplorerTree(treeOwnerRef.current, dirCacheRef.current, owner)
  treeOwnerRef.current = owner
  dirCacheRef.current = snapshot ?? {}
  setDirCache(dirCacheRef.current)
  setListedFor({ worktreeId: activeWorktreeId, worktreePath, hostId })
  setSourceWorkspaceId(snapshot ? activeWorktreeId?.trim() || null : null)
  updateLoadingDirPaths(() => EMPTY_FILE_EXPLORER_LOADING_DIRS)
  setRootError(null)
  if (snapshot) {
    const session = dirLoadTracker.getSession()
    restoreVerificationRef.current = { session, settled: false }
    const settleRestore = (outcome: FileExplorerTreeRefreshOutcome | 'failed'): void => {
      const restore = restoreVerificationRef.current
      if (!restore || restore.session !== session) {
        return
      }
      restore.settled = true
      // An unreadable root waits for reconnect or the next event; retrying it costs a dead timeout.
      if (outcome !== 'root-unreadable') {
        for (const listener of restoreSettledListenersRef.current) {
          listener()
        }
      }
    }
    // Nothing applied this workspace's file changes while it was away, so recheck the snapshot.
    void refreshTree({ wakeWslDistro: options?.wakeWslDistro, restoredSnapshot: true }).then(
      settleRestore,
      () => settleRestore('failed')
    )
  } else if (worktreePath) {
    restoreVerificationRef.current = null
    void loadDir(worktreePath, -1, { force: true, wakeWslDistro: options?.wakeWslDistro })
  } else {
    restoreVerificationRef.current = null
  }
}
