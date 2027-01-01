import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DirCache, UseFileExplorerTreeResult } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import type { FileExplorerLoadingDirsUpdater } from './file-explorer-dir-load-state'
import { getFileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-operation-owner'
import { canFollowFolderLink, readFileExplorerDirectory } from './file-explorer-directory-listing'
import { fileExplorerDirDepth } from './file-explorer-dir-pages'
import { refreshFileExplorerExpandedDirs } from '../watching/file-explorer-expanded-dirs-refresh'
import { fileExplorerRefreshConcurrency } from '../watching/file-explorer-refresh-concurrency'

const FOLLOW_LINK = { followProjectFolderLink: true } as const

export function useFileExplorerBoundedRefresh({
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
}: {
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  hostId?: ExecutionHostId
  dirCacheRef: RefObject<Record<string, DirCache>>
  loadingDirPathsRef: RefObject<ReadonlySet<string>>
  staleDirsRef: RefObject<Map<string, symbol>>
  refreshGenerationRef: RefObject<number>
  dirLoadTracker: FileExplorerDirLoadTracker
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  updateLoadingDirPaths: FileExplorerLoadingDirsUpdater
}) {
  const refreshDirsBounded = useCallback(
    (
      dirPaths: readonly string[],
      worktreeRoot: string,
      refreshGeneration: number,
      options?: { canStartRead?: () => boolean; startAfter?: Promise<unknown> }
    ) => {
      const marksAtRead = new Map<string, symbol | undefined>()
      return refreshFileExplorerExpandedDirs({
        dirs: dirPaths.map((dirPath) => ({
          dirPath,
          depth: fileExplorerDirDepth(worktreeRoot, dirPath)
        })),
        worktreePath: worktreeRoot,
        dirLoadTracker,
        setDirCache,
        updateLoadingDirPaths,
        readDirectory: (dirPath) => {
          marksAtRead.set(dirPath, staleDirsRef.current.get(dirPath))
          return readFileExplorerDirectory(activeWorktreeId, worktreeRoot, dirPath, {
            paged: dirCacheRef.current[dirPath]?.paged,
            minEntries: dirCacheRef.current[dirPath]?.children.length,
            hostId,
            ...(canFollowFolderLink(dirCacheRef.current, dirPath, false) ? FOLLOW_LINK : {})
          })
        },
        maxConcurrentReads: fileExplorerRefreshConcurrency(
          getFileExplorerOperationOwner(activeWorktreeId, hostId)
        ),
        onDirCommitted: (dirPath) => {
          // An older expanded read must not clear a newer collapsed-directory stale mark.
          if (
            refreshGenerationRef.current === refreshGeneration &&
            staleDirsRef.current.get(dirPath) === marksAtRead.get(dirPath)
          ) {
            staleDirsRef.current.delete(dirPath)
          }
        },
        ...options
      })
    },
    [
      activeWorktreeId,
      dirCacheRef,
      dirLoadTracker,
      hostId,
      refreshGenerationRef,
      setDirCache,
      staleDirsRef,
      updateLoadingDirPaths
    ]
  )

  const refreshDirGroup: UseFileExplorerTreeResult['refreshDirGroup'] = useCallback(
    async (dirPaths, canStartRead) => {
      if (worktreePath) {
        await refreshDirsBounded(dirPaths, worktreePath, refreshGenerationRef.current, {
          canStartRead
        })
      }
    },
    [refreshDirsBounded, refreshGenerationRef, worktreePath]
  )

  const refreshReopenedDirs: UseFileExplorerTreeResult['refreshReopenedDirs'] = useCallback(
    async (dirPaths, startAfter) => {
      const unread = dirPaths.filter((dirPath) => !loadingDirPathsRef.current.has(dirPath))
      if (worktreePath) {
        // Before the stale-refresh effect of this same commit, which would re-read the whole tree.
        unread.forEach((dirPath) => staleDirsRef.current.delete(dirPath))
        await refreshDirsBounded(unread, worktreePath, refreshGenerationRef.current, { startAfter })
      }
    },
    [loadingDirPathsRef, refreshDirsBounded, refreshGenerationRef, staleDirsRef, worktreePath]
  )

  return { refreshDirsBounded, refreshDirGroup, refreshReopenedDirs }
}
