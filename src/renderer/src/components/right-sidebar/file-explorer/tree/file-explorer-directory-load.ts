import type { Dispatch, SetStateAction } from 'react'
import type { DirCache } from './file-explorer-types'
import type { FileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import {
  readFileExplorerDirectory,
  canFollowFolderLink,
  keepOpenedDirectoryLinks,
  clearFailedOpenedDirectoryLink
} from './file-explorer-directory-listing'
import { fileExplorerListingToDirCache } from './file-explorer-dir-pages'
import {
  clearFileExplorerDirsLoading,
  markFileExplorerDirsLoading,
  withPendingFileExplorerDirCacheEntries,
  type FileExplorerLoadingDirsUpdater
} from './file-explorer-dir-load-state'
import { describeFileExplorerReadError } from '../panel/file-explorer-read-error'

export type FileExplorerDirLoadOptions = {
  force?: boolean
  failOnError?: boolean
  wakeWslDistro?: boolean
}

export async function loadFileExplorerDir({
  dirPath,
  depth,
  options,
  activeWorktreeId,
  worktreePath,
  dirCache,
  loadingDirPaths,
  dirLoadTracker,
  staleDirs,
  setDirCache,
  updateLoadingDirPaths,
  setRootError,
  setSourceWorkspaceId,
  onRootReadFailed
}: {
  dirPath: string
  depth: number
  options?: FileExplorerDirLoadOptions
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  dirLoadTracker: FileExplorerDirLoadTracker
  staleDirs: Set<string>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  updateLoadingDirPaths: FileExplorerLoadingDirsUpdater
  setRootError: (error: string | null) => void
  setSourceWorkspaceId: (id: string | null) => void
  onRootReadFailed: () => void
}): Promise<boolean> {
  const cache = dirCache
  if (!options?.force && (cache[dirPath]?.children.length > 0 || loadingDirPaths.has(dirPath))) {
    return true
  }
  const loadToken = dirLoadTracker.begin(dirPath)
  const minEntries = cache[dirPath]?.children.length
  const paged = cache[dirPath]?.paged
  // Reads started after stale marking can verify that listing.
  staleDirs.delete(dirPath)
  // Retain cached children while loading so projection shrinkage cannot jump the virtualizer.
  setDirCache((prev) => withPendingFileExplorerDirCacheEntries(prev, [dirPath]))
  updateLoadingDirPaths((prev) => markFileExplorerDirsLoading(prev, [dirPath]))
  try {
    const listing = await readFileExplorerDirectory(activeWorktreeId, worktreePath, dirPath, {
      wakeWslDistro: options?.wakeWslDistro,
      paged,
      minEntries,
      ...(canFollowFolderLink(cache, dirPath, options?.wakeWslDistro)
        ? { followProjectFolderLink: true }
        : {})
    })
    // Only the current read may clear loading; superseded reads must preserve their replacement’s spinner.
    if (!dirLoadTracker.isCurrent(loadToken)) {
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
    if (!dirLoadTracker.isCurrent(loadToken)) {
      return false
    }
    if (depth === -1) {
      // Preserve root errors so authorization/path failures cannot look like empty worktrees.
      setRootError(describeFileExplorerReadError(error))
      setSourceWorkspaceId(null)
      onRootReadFailed()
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
    dirLoadTracker.finish(loadToken)
  }
}
