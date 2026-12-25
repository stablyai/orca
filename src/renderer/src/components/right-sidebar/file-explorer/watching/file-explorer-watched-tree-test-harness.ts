import { act, renderHook } from '@testing-library/react'
import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import { getExplorerEffectiveExpanded } from '../navigation/file-explorer-display-root'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { useFileExplorerTreeLoadEffects } from '../tree/use-file-explorer-tree-load-effects'
import type { UseFileExplorerTreeResult } from '../tree/file-explorer-types'
import { useFileExplorerWatch } from './useFileExplorerWatch'

const NO_EXPANDED = new Set<string>()
const IGNORE_SELECTION: Dispatch<SetStateAction<string | null>> = () => {}
const NOOP = () => {}

type WatchedTreeOptions = {
  heldExpansion?: Set<string>
  heldCache?: UseFileExplorerTreeResult['dirCache']
  displayRootPath?: string
  isNativeDragOver?: boolean
  loadEffects?: boolean
  onRead?: (
    source: 'load-effect' | 'load-effect-full' | 'watch-full' | 'watch-dir',
    path: string
  ) => void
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
  {
    heldExpansion,
    heldCache,
    displayRootPath,
    isNativeDragOver = false,
    loadEffects = false,
    onRead
  }: WatchedTreeOptions = {}
) {
  const storeExpanded = useAppStoreEntry('expandedDirs', worktreeId)
  const expanded = heldExpansion ?? storeExpanded ?? NO_EXPANDED
  const effectiveExpanded = useMemo(
    () => getExplorerEffectiveExpanded(expanded, displayRootPath ?? null, worktreePath),
    [displayRootPath, expanded, worktreePath]
  )
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, worktreeId)
  const { loadDir, refreshDir, refreshTree, isDirLoadOutstanding } = tree
  const loadFromEffect: UseFileExplorerTreeResult['loadDir'] = useCallback(
    (path, depth, options) => {
      const outstanding = isDirLoadOutstanding(path)
      const loaded = loadDir(path, depth, options)
      if ((!outstanding || options?.force) && isDirLoadOutstanding(path)) {
        onRead?.('load-effect', path)
      }
      return loaded
    },
    [isDirLoadOutstanding, loadDir, onRead]
  )
  const refreshFromEffect = useCallback(() => {
    onRead?.('load-effect-full', worktreePath)
    return refreshTree()
  }, [onRead, refreshTree, worktreePath])
  useFileExplorerTreeLoadEffects({
    ...tree,
    workspaceKey: worktreeId,
    visibleFilesWorktreePath: loadEffects ? worktreePath : null,
    displayRootPath,
    expanded: effectiveExpanded,
    savedExpanded: expanded,
    rootError:
      tree.rootError ?? (displayRootPath ? (tree.dirCache[displayRootPath]?.error ?? null) : null),
    resetSelection: NOOP,
    clearNameFilter: NOOP,
    loadDir: loadFromEffect,
    refreshTree: refreshFromEffect
  })
  useFileExplorerWatch({
    worktreePath,
    activeWorktreeId: worktreeId,
    dirCache: heldCache ?? tree.dirCache,
    setDirCache: tree.setDirCache,
    expanded,
    displayRootPath: displayRootPath ?? null,
    setSelectedPath: IGNORE_SELECTION,
    refreshDir: (path) => {
      onRead?.('watch-dir', path)
      return refreshDir(path)
    },
    refreshTree: (options) => {
      onRead?.('watch-full', worktreePath)
      return refreshTree(options)
    },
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
  if (!options?.loadEffects) {
    act(() => hook.result.current.resetAndLoad())
  }
  return { hook, worktreeId }
}
