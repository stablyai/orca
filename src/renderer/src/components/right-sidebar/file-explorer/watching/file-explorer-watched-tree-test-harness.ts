import { act, renderHook } from '@testing-library/react'
import type { Dispatch, SetStateAction } from 'react'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { useFileExplorerWatch } from './useFileExplorerWatch'

const NO_EXPANDED = new Set<string>()
const IGNORE_SELECTION: Dispatch<SetStateAction<string | null>> = () => {}

/** Routes the IPC watch listener into `listeners`, as the preload bridge would deliver events. */
export function captureFsListeners(listeners: ((payload: FsChangedPayload) => void)[]): void {
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        ...window.api?.fs,
        onFsChanged: (listener: (payload: FsChangedPayload) => void) => {
          listeners.push(listener)
          return () => listeners.splice(listeners.indexOf(listener), 1)
        }
      }
    }
  })
}

/** The Files pane's tree and watch, wired as the pane state wires them. */
export function useWatchedTree(
  worktreeId: string,
  worktreePath: string,
  heldExpansion?: Set<string>
) {
  const storeExpanded = useAppStore((s) => s.expandedDirs[worktreeId])
  const expanded = heldExpansion ?? storeExpanded ?? NO_EXPANDED
  const tree = useFileExplorerTree(worktreePath, expanded, worktreeId)
  useFileExplorerWatch({
    worktreePath,
    activeWorktreeId: worktreeId,
    dirCache: tree.dirCache,
    setDirCache: tree.setDirCache,
    expanded,
    setSelectedPath: IGNORE_SELECTION,
    refreshDir: tree.refreshDir,
    refreshTree: tree.refreshTree,
    getCacheOwner: tree.getCacheOwner,
    getLoadSession: tree.getLoadSession,
    hasUnverifiedRestore: tree.hasUnverifiedRestore,
    invalidateDirLoads: tree.invalidateDirLoads,
    isDirLoadOutstanding: tree.isDirLoadOutstanding,
    subscribeRestoreSettled: tree.subscribeRestoreSettled,
    inlineInput: null,
    dragSourcePath: null,
    isNativeDragOver: false
  })
  return tree
}

let mounts = 0

/** A fresh local workspace per mount: kept tree snapshots are module state and must not cross tests. */
export function mountWatchedWorkspace(
  worktreePath: string,
  expanded: string[] = [],
  heldExpansion?: Set<string>
) {
  const repoId = `R${++mounts}`
  const worktreeId = `${repoId}::${worktreePath}`
  useAppStore.setState({
    repos: [{ id: repoId, path: worktreePath, displayName: 'r', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { [repoId]: [makeWorktree({ id: worktreeId, repoId, path: worktreePath })] },
    activeWorktreeId: worktreeId,
    expandedDirs: { [worktreeId]: new Set(expanded) }
  })
  const hook = renderHook(() => useWatchedTree(worktreeId, worktreePath, heldExpansion))
  act(() => hook.result.current.resetAndLoad())
  return { hook, worktreeId }
}
