import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  DirCache,
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from '@/lib/files/explorer/file-explorer-types'
import {
  createFileExplorerDirLoadTracker,
  trackFileExplorerExpandedRefresh
} from './file-explorer-dir-load-tracker'
import { markOpenedPathAsDirectory } from './file-explorer-directory-listing'
import { fileExplorerDirDepth } from './file-explorer-dir-pages'
import { useFileExplorerLoadMoreDir } from './use-file-explorer-load-more'
import { useFileExplorerBoundedRefresh } from './use-file-explorer-bounded-refresh'
import { createSubtreeMatcher } from '../watching/file-explorer-watcher-reconcile'
import { markFileExplorerRefreshStaleDirs } from '../watching/file-explorer-stale-dir-cache'
import {
  loadFileExplorerDir,
  type FileExplorerDirLoadOptions
} from './file-explorer-directory-load'
import {
  clearFileExplorerDirsLoading,
  EMPTY_FILE_EXPLORER_LOADING_DIRS
} from './file-explorer-dir-load-state'
import { resetFileExplorerTree } from './file-explorer-tree-reset'
import {
  useFileExplorerShownListings,
  type FileExplorerListedWorkspace
} from './use-file-explorer-shown-listings'
import { useFileExplorerStatPath } from './use-file-explorer-stat-path'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'
import {
  fileExplorerWorktreeSnapshotKey,
  foldersToRecheck,
  keepFileExplorerTree,
  type FileExplorerTreeOwner
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'

/** Owns worktree-addressed directory caches and load tokens; display scoping changes traversal rather than cache identity. */
export function useFileExplorerTree(
  worktreePath: string | null,
  expanded: Set<string>,
  activeWorktreeId?: string | null
): UseFileExplorerTreeResult {
  const explorerScope = useFileExplorerWorkspaceScope()
  const hostId = explorerScope?.hostId
  const [dirCache, setDirCache] = useState<Record<string, DirCache>>({})
  const [loadingDirPaths, setLoadingDirPaths] = useState<ReadonlySet<string>>(
    EMPTY_FILE_EXPLORER_LOADING_DIRS
  )
  const [rootError, setRootError] = useState<string | null>(null)
  const [sourceWorkspaceId, setSourceWorkspaceId] = useState<string | null>(null)
  const [listedFor, setListedFor] = useState<FileExplorerListedWorkspace | null>(null)
  const shown = useFileExplorerShownListings(
    { dirCache, sourceWorkspaceId },
    listedFor,
    activeWorktreeId,
    worktreePath,
    hostId
  )
  const dirCacheRef = useRef(dirCache)
  useLayoutEffect(() => {
    dirCacheRef.current = dirCache
  }, [dirCache])
  // Keep this ref authoritative: render writes may be discarded, and state mirrors lag long enough to admit duplicate reads.
  const loadingDirPathsRef = useRef<ReadonlySet<string>>(EMPTY_FILE_EXPLORER_LOADING_DIRS)
  const updateLoadingDirPaths = useCallback(
    (update: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
      const next = update(loadingDirPathsRef.current)
      if (next === loadingDirPathsRef.current) {
        return
      }
      loadingDirPathsRef.current = next
      setLoadingDirPaths(next)
    },
    []
  )
  const [dirLoadTracker] = useState(createFileExplorerDirLoadTracker)
  // Expansion effects need marks from refreshes newer than their render; state would lag one render.
  const staleDirsRef = useRef(new Map<string, symbol>())
  const refreshGenerationRef = useRef(0)
  // The workspace dirCache was listed for, which trails worktreePath until the next reset.
  const treeOwnerRef = useRef<FileExplorerTreeOwner | null>(null)
  // A restored snapshot is unverified until a full refresh of its session returns 'refreshed'.
  const restoreVerificationRef = useRef<{ session: number; settled: boolean } | null>(null)
  const restoreSettledListenersRef = useRef(new Set<() => void>())

  useEffect(() => {
    const refreshGeneration = refreshGenerationRef
    const treeOwner = treeOwnerRef
    const cache = dirCacheRef
    return () => {
      // A replaced host must not keep launching the old tree's queued directory reads.
      refreshGeneration.current++
      dirLoadTracker.reset()
      keepFileExplorerTree(treeOwner.current, cache.current)
    }
  }, [dirLoadTracker])

  const loadDir = useCallback(
    (dirPath: string, depth: number, options?: FileExplorerDirLoadOptions) =>
      loadFileExplorerDir({
        dirPath,
        depth,
        options: hostId ? { ...options, hostId } : options,
        activeWorktreeId,
        worktreePath,
        dirCache: dirCacheRef.current,
        loadingDirPaths: loadingDirPathsRef.current,
        dirLoadTracker,
        staleDirs: staleDirsRef.current,
        setDirCache,
        updateLoadingDirPaths,
        setRootError,
        setSourceWorkspaceId
      }),
    [activeWorktreeId, dirLoadTracker, hostId, updateLoadingDirPaths, worktreePath]
  )

  const markPathAsDirectory = useCallback(
    (path: string) => setDirCache((prev) => markOpenedPathAsDirectory(prev, path)),
    []
  )

  const statPath = useFileExplorerStatPath(activeWorktreeId, worktreePath, hostId)

  const { refreshDirsBounded, refreshDirGroup, refreshReopenedDirs } =
    useFileExplorerBoundedRefresh({
      activeWorktreeId,
      worktreePath,
      hostId,
      dirCacheRef,
      loadingDirPathsRef,
      staleDirsRef,
      refreshGenerationRef,
      dirLoadTracker,
      setDirCache,
      updateLoadingDirPaths
    })

  const refreshTree = useCallback(
    async (options?: FileExplorerTreeRefreshOptions): Promise<FileExplorerTreeRefreshOutcome> => {
      if (!worktreePath) {
        // No read means superseded; root-unreadable tells callers to drop pending refreshes.
        return 'superseded'
      }
      const refreshGeneration = ++refreshGenerationRef.current
      markFileExplorerRefreshStaleDirs(
        staleDirsRef.current,
        dirCacheRef.current,
        worktreePath,
        expanded
      )
      const { dirs: capturedDirs, skipped } = foldersToRecheck(
        expanded,
        worktreePath,
        dirCacheRef.current,
        options
      )
      const refreshSession = dirLoadTracker.getSession()
      let rootReadFailed = false
      const invalidations = trackFileExplorerExpandedRefresh(dirLoadTracker, capturedDirs)
      const rootLoadCompleted = await loadDir(worktreePath, -1, {
        force: true,
        failOnError: true,
        wakeWslDistro: options?.wakeWslDistro,
        onRootReadFailed: () => {
          rootReadFailed = true
        }
      }).catch(invalidations.abandon)
      const recheckedDirs = invalidations.finish()
      const sessionCurrent = dirLoadTracker.isSessionCurrent(refreshSession)
      if (!rootLoadCompleted || !sessionCurrent) {
        // A watcher read superseded the restore's root; the stale-refresh effect rechecks these.
        if (options?.restoredSnapshot && sessionCurrent && !rootReadFailed) {
          recheckedDirs.forEach((dirPath) => staleDirsRef.current.set(dirPath, Symbol()))
          // A new cache identity re-runs the stale-refresh effect even if the watcher read already committed.
          setDirCache((prev) => ({ ...prev }))
        }
        // Callers handle root failure and supersession differently; neither verified the expanded dirs.
        return sessionCurrent && rootReadFailed ? 'root-unreadable' : 'superseded'
      }
      if (options?.canStartRead?.() === false) {
        return 'superseded'
      }
      const allDirsCommitted = await refreshDirsBounded(
        recheckedDirs,
        worktreePath,
        refreshGeneration,
        { canStartRead: options?.canStartRead }
      )
      if (!allDirsCommitted || options?.canStartRead?.() === false) {
        return 'superseded'
      }
      if (!skipped && dirLoadTracker.isSessionCurrent(refreshSession)) {
        restoreVerificationRef.current = null
      }
      return skipped ? 'partial' : 'refreshed'
    },
    [dirLoadTracker, expanded, loadDir, refreshDirsBounded, worktreePath]
  )

  const refreshDir = useCallback(
    async (dirPath: string, options?: { wakeWslDistro?: boolean }) => {
      if (!worktreePath) {
        return
      }
      // A late import can still refresh a hidden tree, but not one reset for another workspace.
      const owner = treeOwnerRef.current
      if (
        owner &&
        owner.workspaceKey !==
          fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath, hostId)
      ) {
        return
      }
      await loadDir(dirPath, fileExplorerDirDepth(worktreePath, dirPath), {
        force: true,
        wakeWslDistro: options?.wakeWslDistro
      })
    },
    [activeWorktreeId, hostId, worktreePath, loadDir]
  )

  const loadMoreDir = useFileExplorerLoadMoreDir({
    activeWorktreeId,
    worktreePath,
    hostId,
    dirCacheRef,
    loadingDirPathsRef,
    dirLoadTracker,
    setDirCache,
    updateLoadingDirPaths
  })

  const markDirsStale = useCallback((paths: string[]) => {
    for (const path of paths) {
      staleDirsRef.current.set(path, Symbol())
    }
  }, [])

  const isDirStale = useCallback((dirPath: string) => staleDirsRef.current.has(dirPath), [])

  const rootCache = worktreePath ? dirCache[worktreePath] : undefined

  const resetAndLoad = useCallback(
    (options?: { wakeWslDistro?: boolean }) => {
      resetFileExplorerTree({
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
      })
    },
    [
      activeWorktreeId,
      dirLoadTracker,
      hostId,
      worktreePath,
      loadDir,
      refreshTree,
      updateLoadingDirPaths
    ]
  )

  const getCacheOwner = useCallback(() => treeOwnerRef.current, [])
  const getLoadSession = useCallback(() => dirLoadTracker.getSession(), [dirLoadTracker])
  const hasUnverifiedRestore = useCallback(() => {
    const restore = restoreVerificationRef.current
    return !!restore && restore.settled && restore.session === dirLoadTracker.getSession()
  }, [dirLoadTracker])
  const isDirLoadOutstanding = useCallback(
    (dirPath: string) => dirLoadTracker.findOutstanding(dirPath) !== undefined,
    [dirLoadTracker]
  )
  const invalidateDirLoads = useCallback(
    (roots: ReadonlySet<string>, scope?: 'subtree' | 'exact') => {
      const invalidated = dirLoadTracker.invalidateSubtree(createSubtreeMatcher(roots, scope))
      // A superseded read never clears its own loading mark.
      updateLoadingDirPaths((prev) => clearFileExplorerDirsLoading(prev, invalidated))
      return invalidated
    },
    [dirLoadTracker, updateLoadingDirPaths]
  )
  const subscribeRestoreSettled = useCallback((listener: () => void) => {
    const listeners = restoreSettledListenersRef.current
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  return {
    dirCache,
    ...shown,
    setDirCache,
    loadingDirPaths,
    rootCache,
    rootError,
    loadDir,
    statPath,
    markPathAsDirectory,
    refreshTree,
    refreshDir,
    refreshDirGroup,
    refreshReopenedDirs,
    loadMoreDir,
    isDirStale,
    markDirsStale,
    resetAndLoad,
    getCacheOwner,
    getLoadSession,
    hasUnverifiedRestore,
    isDirLoadOutstanding,
    invalidateDirLoads,
    subscribeRestoreSettled
  }
}
