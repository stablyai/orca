import type { Dispatch, SetStateAction } from 'react'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerDirLoadTracker } from './file-explorer-dir-load-tracker'
import {
  readFileExplorerDirectory,
  canFollowFolderLink,
  keepOpenedDirectoryLinks,
  clearFailedOpenedDirectoryLink
} from './file-explorer-directory-listing'
import {
  fileExplorerListingToDirCache,
  keepUnchangedFileExplorerListing
} from './file-explorer-dir-pages'
import {
  clearFileExplorerDirsLoading,
  markFileExplorerDirsLoading,
  withPendingFileExplorerDirCacheEntries,
  withoutFileExplorerDirError,
  type FileExplorerLoadingDirsUpdater
} from './file-explorer-dir-load-state'
import { describeFileExplorerReadError } from '../panel/file-explorer-read-error'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  fileExplorerWakeReadToAwait,
  noteFileExplorerRootListed,
  trackFileExplorerWakeRead
} from './file-explorer-wake-reads'

export type FileExplorerDirLoadOptions = {
  force?: boolean
  failOnError?: boolean
  wakeWslDistro?: boolean
  onRootReadFailed?: () => void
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
  setSourceWorkspaceId
}: {
  dirPath: string
  depth: number
  options?: FileExplorerDirLoadOptions
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  dirLoadTracker: FileExplorerDirLoadTracker
  staleDirs: Map<string, symbol>
  setDirCache: Dispatch<SetStateAction<Record<string, DirCache>>>
  updateLoadingDirPaths: FileExplorerLoadingDirsUpdater
  setRootError: (error: string | null) => void
  setSourceWorkspaceId: (id: string | null) => void
}): Promise<boolean> {
  const cache = dirCache
  if (!options?.force && (cache[dirPath]?.children.length > 0 || loadingDirPaths.has(dirPath))) {
    return true
  }
  // A background read must not replace a user act's read that may be starting its WSL distro.
  const wakeRead = options?.wakeWslDistro
    ? null
    : fileExplorerWakeReadToAwait(dirLoadTracker, dirPath, worktreePath)
  const session = dirLoadTracker.getSession()
  const outcome = wakeRead ? await wakeRead : 'read'
  // A wake timeout can resume after a reset, before this read has a token of its own.
  if (!dirLoadTracker.isSessionCurrent(session)) {
    return false
  }
  if (outcome !== 'read') {
    if (outcome === 'failed' && depth === -1) {
      options?.onRootReadFailed?.()
    }
    return outcome === 'failed' && !options?.failOnError
  }
  const loadToken = dirLoadTracker.begin(dirPath)
  const settleWakeRead = options?.wakeWslDistro
    ? trackFileExplorerWakeRead(dirLoadTracker, dirPath, loadToken)
    : undefined
  const minEntries = cache[dirPath]?.children.length
  const paged = cache[dirPath]?.paged
  // Reads started after stale marking can verify that listing.
  staleDirs.delete(dirPath)
  // Retain cached children while loading so projection shrinkage cannot jump the virtualizer.
  setDirCache((prev) => withPendingFileExplorerDirCacheEntries(prev, [dirPath]))
  if (settleWakeRead && parseWslUncPath(dirPath)) {
    // A user act may be starting this distro now; its earlier "not running" no longer holds.
    setDirCache((prev) => withoutFileExplorerDirError(prev, dirPath))
    if (depth === -1) {
      setRootError(null)
    }
  }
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
      noteFileExplorerRootListed(dirPath)
      setRootError(null)
      setSourceWorkspaceId(activeWorktreeId?.trim() || null)
    }
    const listed = fileExplorerListingToDirCache(listing, dirPath, depth, worktreePath)
    setDirCache((prev) => {
      const shown = prev[dirPath]
      return {
        ...prev,
        [dirPath]: keepUnchangedFileExplorerListing(shown, {
          ...listed,
          children: keepOpenedDirectoryLinks(shown?.children, listed.children, prev)
        })
      }
    })
    updateLoadingDirPaths((prev) => clearFileExplorerDirsLoading(prev, [dirPath]))
    settleWakeRead?.('listed')
    return true
  } catch (error) {
    if (!dirLoadTracker.isCurrent(loadToken)) {
      return false
    }
    if (depth === -1) {
      // Preserve root errors so authorization/path failures cannot look like empty worktrees.
      setRootError(describeFileExplorerReadError(error))
      setSourceWorkspaceId(null)
      options?.onRootReadFailed?.()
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
    settleWakeRead?.('failed')
    return !options?.failOnError
  } finally {
    settleWakeRead?.('superseded')
    dirLoadTracker.finish(loadToken)
  }
}
