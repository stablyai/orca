import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  DirCache,
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from './file-explorer-types'
import {
  createFileExplorerDirLoadTracker,
  trackFileExplorerExpandedRefresh
} from './file-explorer-dir-load-tracker'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOwnerUnresolvedMessage,
  getFileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'
import {
  markOpenedPathAsDirectory,
  canFollowFolderLink,
  readFileExplorerDirectory
} from './file-explorer-directory-listing'
import { fileExplorerDirDepth } from './file-explorer-dir-pages'
import { useFileExplorerLoadMoreDir } from './use-file-explorer-load-more'
import { refreshFileExplorerExpandedDirs } from '../watching/file-explorer-expanded-dirs-refresh'
import { createSubtreeMatcher } from '../watching/file-explorer-watcher-reconcile'
import { markFileExplorerRefreshStaleDirs } from '../watching/file-explorer-stale-dir-cache'
import { fileExplorerRefreshConcurrency } from '../watching/file-explorer-refresh-concurrency'
import {
  loadFileExplorerDir,
  type FileExplorerDirLoadOptions
} from './file-explorer-directory-load'
import {
  clearFileExplorerDirsLoading,
  EMPTY_FILE_EXPLORER_LOADING_DIRS
} from './file-explorer-dir-load-state'
import { resetFileExplorerTree } from './file-explorer-tree-reset'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import {
  foldersToRecheck,
  keepFileExplorerTree,
  type FileExplorerTreeOwner
} from './file-explorer-worktree-snapshots'

/** Owns worktree-addressed directory caches and load tokens; display scoping changes traversal rather than cache identity. */
const FOLLOW_LINK = { followProjectFolderLink: true } as const

export function useFileExplorerTree(
  worktreePath: string | null,
  expanded: Set<string>,
  activeWorktreeId?: string | null
): UseFileExplorerTreeResult {
  const [dirCache, setDirCache] = useState<Record<string, DirCache>>({})
  const [loadingDirPaths, setLoadingDirPaths] = useState<ReadonlySet<string>>(
    EMPTY_FILE_EXPLORER_LOADING_DIRS
  )
  const [rootError, setRootError] = useState<string | null>(null)
  const [sourceWorkspaceId, setSourceWorkspaceId] = useState<string | null>(null)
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
  const staleDirsRef = useRef(new Set<string>())
  const refreshGenerationRef = useRef(0)
  // Distinguish root failure from supersession because loadDir returns false for both.
  const rootReadFailedRef = useRef(false)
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
        options,
        activeWorktreeId,
        worktreePath,
        dirCache: dirCacheRef.current,
        loadingDirPaths: loadingDirPathsRef.current,
        dirLoadTracker,
        staleDirs: staleDirsRef.current,
        setDirCache,
        updateLoadingDirPaths,
        setRootError,
        setSourceWorkspaceId,
        onRootReadFailed: () => {
          rootReadFailedRef.current = true
        }
      }),
    [activeWorktreeId, dirLoadTracker, updateLoadingDirPaths, worktreePath]
  )

  const markPathAsDirectory = useCallback(
    (path: string) => setDirCache((prev) => markOpenedPathAsDirectory(prev, path)),
    []
  )

  const statPath = useCallback(
    async (path: string) => {
      const operationOwner = getFileExplorerOperationOwner(activeWorktreeId)
      const route = getFileExplorerOperationRoute(operationOwner)
      if (!route) {
        throw new Error(getFileExplorerOwnerUnresolvedMessage())
      }
      return statUserOpenedPath(
        {
          target: route.target,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId: route.connectionId
        },
        path
      )
    },
    [activeWorktreeId, worktreePath]
  )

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
      const capturedDirs = foldersToRecheck(
        expanded,
        worktreePath,
        dirCacheRef.current,
        options
      ).filter((dirPath) => !options?.skipDir?.(dirPath))
      const refreshSession = dirLoadTracker.getSession()
      rootReadFailedRef.current = false
      const invalidations = trackFileExplorerExpandedRefresh(dirLoadTracker, capturedDirs)
      const rootLoadCompleted = await loadDir(worktreePath, -1, {
        force: true,
        failOnError: true,
        wakeWslDistro: options?.wakeWslDistro
      }).catch(invalidations.abandon)
      const recheckedDirs = invalidations.finish()
      const sessionCurrent = dirLoadTracker.isSessionCurrent(refreshSession)
      if (!rootLoadCompleted || !sessionCurrent) {
        // A watcher read superseded the restore's root; the stale-refresh effect rechecks these.
        if (options?.restoredSnapshot && sessionCurrent && !rootReadFailedRef.current) {
          recheckedDirs.forEach((dirPath) => staleDirsRef.current.add(dirPath))
          // A new cache identity re-runs the stale-refresh effect even if the watcher read already committed.
          setDirCache((prev) => ({ ...prev }))
        }
        // Callers handle root failure and supersession differently; neither verified the expanded dirs.
        return rootReadFailedRef.current ? 'root-unreadable' : 'superseded'
      }
      if (options?.canStartRead?.() === false) {
        return 'superseded'
      }
      const allDirsCommitted = await refreshFileExplorerExpandedDirs({
        dirs: recheckedDirs.map((dirPath) => ({
          dirPath,
          depth: fileExplorerDirDepth(worktreePath, dirPath)
        })),
        worktreePath,
        dirLoadTracker,
        setDirCache,
        updateLoadingDirPaths,
        readDirectory: (dirPath) =>
          readFileExplorerDirectory(activeWorktreeId, worktreePath, dirPath, {
            paged: dirCacheRef.current[dirPath]?.paged,
            minEntries: dirCacheRef.current[dirPath]?.children.length,
            ...(canFollowFolderLink(dirCacheRef.current, dirPath, false) ? FOLLOW_LINK : {})
          }),
        maxConcurrentReads: fileExplorerRefreshConcurrency(
          getFileExplorerOperationOwner(activeWorktreeId)
        ),
        onDirCommitted: (dirPath) => {
          // An older expanded read must not clear a newer collapsed-directory stale mark.
          if (refreshGenerationRef.current === refreshGeneration) {
            staleDirsRef.current.delete(dirPath)
          }
        },
        canStartRead: options?.canStartRead
      })
      const verified = allDirsCommitted && options?.canStartRead?.() !== false
      if (verified && dirLoadTracker.isSessionCurrent(refreshSession)) {
        restoreVerificationRef.current = null
      }
      return verified ? 'refreshed' : 'superseded'
    },
    [activeWorktreeId, dirLoadTracker, expanded, loadDir, updateLoadingDirPaths, worktreePath]
  )

  const refreshDir = useCallback(
    async (dirPath: string, options?: { wakeWslDistro?: boolean }) => {
      if (!worktreePath) {
        return
      }
      await loadDir(dirPath, fileExplorerDirDepth(worktreePath, dirPath), {
        force: true,
        wakeWslDistro: options?.wakeWslDistro
      })
    },
    [worktreePath, loadDir]
  )

  const loadMoreDir = useFileExplorerLoadMoreDir({
    activeWorktreeId,
    worktreePath,
    dirCacheRef,
    loadingDirPathsRef,
    dirLoadTracker,
    setDirCache,
    updateLoadingDirPaths
  })

  const isDirStale = useCallback((dirPath: string) => staleDirsRef.current.has(dirPath), [])

  const rootCache = worktreePath ? dirCache[worktreePath] : undefined

  const resetAndLoad = useCallback(
    (options?: { wakeWslDistro?: boolean }) => {
      resetFileExplorerTree({
        activeWorktreeId,
        worktreePath,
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
        setRootError,
        loadDir,
        refreshTree,
        updateLoadingDirPaths
      })
    },
    [activeWorktreeId, dirLoadTracker, worktreePath, loadDir, refreshTree, updateLoadingDirPaths]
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
    (roots: ReadonlySet<string>) => {
      const invalidated = dirLoadTracker.invalidateSubtree(createSubtreeMatcher(roots))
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
    setDirCache,
    sourceWorkspaceId,
    loadingDirPaths,
    rootCache,
    rootError,
    loadDir,
    statPath,
    markPathAsDirectory,
    refreshTree,
    refreshDir,
    loadMoreDir,
    isDirStale,
    resetAndLoad,
    getCacheOwner,
    getLoadSession,
    hasUnverifiedRestore,
    isDirLoadOutstanding,
    invalidateDirLoads,
    subscribeRestoreSettled
  }
}
