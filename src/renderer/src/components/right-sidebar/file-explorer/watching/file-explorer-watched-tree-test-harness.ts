import { act, renderHook } from '@testing-library/react'
import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { getExplorerEffectiveExpanded } from '../navigation/file-explorer-display-root'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { useFileExplorerWatch } from './useFileExplorerWatch'

const NO_EXPANDED = new Set<string>()
const IGNORE_SELECTION: Dispatch<SetStateAction<string | null>> = () => {}

type WatchedTreeOptions = {
  heldExpansion?: Set<string>
  displayRootPath?: string
  isNativeDragOver?: boolean
}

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
  { heldExpansion, displayRootPath, isNativeDragOver = false }: WatchedTreeOptions = {}
) {
  const storeExpanded = useAppStore((s) => s.expandedDirs[worktreeId])
  const expanded = heldExpansion ?? storeExpanded ?? NO_EXPANDED
  const effectiveExpanded = useMemo(
    () => getExplorerEffectiveExpanded(expanded, displayRootPath ?? null),
    [displayRootPath, expanded]
  )
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, worktreeId)
  useFileExplorerWatch({
    worktreePath,
    activeWorktreeId: worktreeId,
    dirCache: tree.dirCache,
    setDirCache: tree.setDirCache,
    expanded,
    displayRootPath: displayRootPath ?? null,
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
    isNativeDragOver
  })
  return { ...tree, effectiveExpanded }
}

let mounts = 0

/** A fresh local workspace per mount: kept tree snapshots are module state and must not cross tests. */
export function mountWatchedWorkspace(
  worktreePath: string,
  expanded: string[] = [],
  options?: WatchedTreeOptions
) {
  const repoId = `R${++mounts}`
  const worktreeId = `${repoId}::${worktreePath}`
  useAppStore.setState({
    repos: [{ id: repoId, path: worktreePath, displayName: 'r', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { [repoId]: [makeWorktree({ id: worktreeId, repoId, path: worktreePath })] },
    activeWorktreeId: worktreeId,
    expandedDirs: { [worktreeId]: new Set(expanded) }
  })
  const hook = renderHook((props) => useWatchedTree(worktreeId, worktreePath, props), {
    initialProps: options
  })
  act(() => hook.result.current.resetAndLoad())
  return { hook, worktreeId }
}
