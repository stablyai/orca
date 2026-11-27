import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DirCache,
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome,
  UseFileExplorerTreeResult
} from './file-explorer-types'
import { createFileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import {
  getFileExplorerOperationOwner,
  getFileExplorerOwnerUnresolvedMessage,
  getFileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'
import {
  keepOpenedDirectoryLinks,
  clearFailedOpenedDirectoryLink,
  markOpenedPathAsDirectory,
  canFollowFolderLink,
  readFileExplorerDirectory
} from './file-explorer-directory-listing'
import { fileExplorerDirDepth, fileExplorerListingToDirCache } from './file-explorer-dir-pages'
import { useFileExplorerLoadMoreDir } from './use-file-explorer-load-more'
import { refreshFileExplorerExpandedDirs } from '../watching/file-explorer-expanded-dirs-refresh'
import { createSubtreeMatcher } from '../watching/file-explorer-watcher-reconcile'
import { collectStaleDirCachePaths } from '../watching/file-explorer-stale-dir-cache'
import { fileExplorerRefreshConcurrency } from '../watching/file-explorer-refresh-concurrency'
import { describeFileExplorerReadError } from '../panel/file-explorer-read-error'
import {
  clearFileExplorerDirsLoading,
  EMPTY_FILE_EXPLORER_LOADING_DIRS,
  markFileExplorerDirsLoading,
  withPendingFileExplorerDirCacheEntries
} from './file-explorer-dir-load-state'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import {
  fileExplorerTreeOwner,
  foldersToRecheck,
  keepFileExplorerTree,
  switchFileExplorerTree,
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
  dirCacheRef.current = dirCache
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
  const dirLoadTrackerRef = useRef<ReturnType<typeof createFileExplorerDirLoadTracker>>(undefined!)
  dirLoadTrackerRef.current ??= createFileExplorerDirLoadTracker()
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
    const tracker = dirLoadTrackerRef.current
    const refreshGeneration = refreshGenerationRef
    const treeOwner = treeOwnerRef
    const cache = dirCacheRef
    return () => {
      // A replaced host must not keep launching the old tree's queued directory reads.
      refreshGeneration.current++
      tracker?.reset()
      keepFileExplorerTree(treeOwner.current, cache.current)
    }
  }, [])

  const loadDir = useCallback(
    async (
      dirPath: string,
      depth: number,
      options?: { force?: boolean; failOnError?: boolean; wakeWslDistro?: boolean }
    ) => {
      const cache = dirCacheRef.current
      if (
        !options?.force &&
        (cache[dirPath]?.children.length > 0 || loadingDirPathsRef.current.has(dirPath))
      ) {
        return true
      }
      const loadToken = dirLoadTrackerRef.current.begin(dirPath)
      const minEntries = cache[dirPath]?.children.length
      const paged = cache[dirPath]?.paged
      // Reads started after stale marking can verify that listing.
      staleDirsRef.current.delete(dirPath)
      // Retain cached children while loading so projection shrinkage cannot jump the virtualizer.
      setDirCache((prev) => withPendingFileExplorerDirCacheEntries(prev, [dirPath]))
      updateLoadingDirPaths((prev) => markFileExplorerDirsLoading(prev, [dirPath]))
      try {
        const listing = await readFileExplorerDirectory(activeWorktreeId, worktreePath, dirPath, {
          wakeWslDistro: options?.wakeWslDistro,
          paged,
          minEntries,
          ...(canFollowFolderLink(cache, dirPath, options?.wakeWslDistro) ? FOLLOW_LINK : {})
        })
        // Only the current read may clear loading; superseded reads must preserve their replacement’s spinner.
        if (!dirLoadTrackerRef.current.isCurrent(loadToken)) {
          return false
        }
        if (depth === -1) {
          setRootError(null)
          setSourceWorkspaceId(activeWorktreeId?.trim() || null)
        }
        const listed = fileExplorerListingToDirCache(listing, dirPath, depth, worktreePath)
        setDirCache((prev) => ({
          ...prev,
          [dirPath]: {
            ...listed,
            children: keepOpenedDirectoryLinks(prev[dirPath]?.children, listed.children, prev)
          }
        }))
        updateLoadingDirPaths((prev) => clearFileExplorerDirsLoading(prev, [dirPath]))
        return true
      } catch (error) {
        if (!dirLoadTrackerRef.current.isCurrent(loadToken)) {
          return false
        }
        if (depth === -1) {
          // Preserve root errors so authorization/path failures cannot look like empty worktrees.
          setRootError(describeFileExplorerReadError(error))
          setSourceWorkspaceId(null)
          rootReadFailedRef.current = true
        }
        setDirCache((prev) =>
          clearFailedOpenedDirectoryLink(
            {
              ...prev,
              [dirPath]: {
                ...prev[dirPath],
                children: prev[dirPath]?.children ?? [],
                error: describeFileExplorerReadError(error)
              }
            },
            dirPath
          )
        )
        updateLoadingDirPaths((prev) => clearFileExplorerDirsLoading(prev, [dirPath]))
        return !options?.failOnError
      } finally {
        dirLoadTrackerRef.current.finish(loadToken)
      }
    },
    [activeWorktreeId, updateLoadingDirPaths, worktreePath]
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
      // Retain children to prevent virtualizer jumps; union stale marks before reading because supersession may skip verification, and prune uncached paths to bound marks.
      for (const dirPath of staleDirsRef.current) {
        if (dirCacheRef.current[dirPath] === undefined) {
          staleDirsRef.current.delete(dirPath)
        }
      }
      // Callers use the latest callback, so expanded reflects the current traversal.
      for (const dirPath of collectStaleDirCachePaths(
        dirCacheRef.current,
        worktreePath,
        expanded
      )) {
        staleDirsRef.current.add(dirPath)
      }
      const capturedDirs = foldersToRecheck(
        expanded,
        worktreePath,
        dirCacheRef.current,
        options
      ).filter((dirPath) => !options?.skipDir?.(dirPath))
      const refreshSession = dirLoadTrackerRef.current.getSession()
      rootReadFailedRef.current = false
      // Dirs captured here have no token while the root is read; a delete meanwhile must still drop them.
      const invalidations = dirLoadTrackerRef.current.watchInvalidations(capturedDirs)
      let rootLoadCompleted: boolean
      let recheckedDirs: string[]
      try {
        // Propagate root failure before expanded waves; 200 dead dirs would otherwise impose about 50 sequential transport timeouts.
        rootLoadCompleted = await loadDir(worktreePath, -1, {
          force: true,
          failOnError: true,
          wakeWslDistro: options?.wakeWslDistro
        })
        recheckedDirs = capturedDirs.filter((dirPath) => !invalidations.invalidatedSince(dirPath))
      } finally {
        invalidations.end()
      }
      const sessionCurrent = dirLoadTrackerRef.current.isSessionCurrent(refreshSession)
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
        dirLoadTracker: dirLoadTrackerRef.current,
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
      if (verified && dirLoadTrackerRef.current.isSessionCurrent(refreshSession)) {
        restoreVerificationRef.current = null
      }
      return verified ? 'refreshed' : 'superseded'
    },
    [activeWorktreeId, expanded, loadDir, updateLoadingDirPaths, worktreePath]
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
    dirLoadTrackerRef,
    setDirCache,
    updateLoadingDirPaths
  })

  const isDirStale = useCallback((dirPath: string) => staleDirsRef.current.has(dirPath), [])

  const rootCache = worktreePath ? dirCache[worktreePath] : undefined

  const resetAndLoad = useCallback(
    (options?: { wakeWslDistro?: boolean }) => {
      refreshGenerationRef.current++
      // Reset tokens so previous-worktree responses cannot repopulate the cleared tree.
      dirLoadTrackerRef.current.reset()
      staleDirsRef.current.clear()
      const owner = fileExplorerTreeOwner(activeWorktreeId, worktreePath)
      // A same-workspace reset (setting change, error retry) finds no snapshot and lists afresh.
      const snapshot = switchFileExplorerTree(treeOwnerRef.current, dirCacheRef.current, owner)
      treeOwnerRef.current = owner
      dirCacheRef.current = snapshot ?? {}
      setDirCache(dirCacheRef.current)
      setSourceWorkspaceId(snapshot ? activeWorktreeId?.trim() || null : null)
      updateLoadingDirPaths(() => EMPTY_FILE_EXPLORER_LOADING_DIRS)
      setRootError(null)
      if (snapshot) {
        const session = dirLoadTrackerRef.current.getSession()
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
    },
    [activeWorktreeId, worktreePath, loadDir, refreshTree, updateLoadingDirPaths]
  )

  const getCacheOwner = useCallback(() => treeOwnerRef.current, [])
  const getLoadSession = useCallback(() => dirLoadTrackerRef.current.getSession(), [])
  const hasUnverifiedRestore = useCallback(() => {
    const restore = restoreVerificationRef.current
    return (
      !!restore && restore.settled && restore.session === dirLoadTrackerRef.current.getSession()
    )
  }, [])
  const isDirLoadOutstanding = useCallback(
    (dirPath: string) => dirLoadTrackerRef.current.findOutstanding(dirPath) !== undefined,
    []
  )
  const invalidateDirLoads = useCallback(
    (roots: ReadonlySet<string>) => {
      const invalidated = dirLoadTrackerRef.current.invalidateSubtree(createSubtreeMatcher(roots))
      // A superseded read never clears its own loading mark.
      updateLoadingDirPaths((prev) => clearFileExplorerDirsLoading(prev, invalidated))
      return invalidated
    },
    [updateLoadingDirPaths]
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
