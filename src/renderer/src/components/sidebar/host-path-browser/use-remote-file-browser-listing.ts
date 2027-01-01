import { useCallback, useRef, type RefObject } from 'react'
import { browseRemoteHostDirectory } from '@/runtime/files/reads/runtime-remote-directory-browser'
import type { DirEntry } from './remote-file-browser-entry-actions'
import { exactHostBrowsePath } from '#shared/file-access/host-browse-paths'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'

export type BrowseResult = {
  resolvedPath: string
  entries: DirEntry[]
  pathFlavor: FilesystemPathFlavor
}

export type FetchListing = (dirPath: string) => Promise<BrowseResult>

type RemoteFileBrowserListing = {
  fetchListing: FetchListing
  homePathRef: RefObject<string | null>
}

export function useRemoteFileBrowserListing(
  targetId: string | undefined,
  runtimeEnvironmentId: string | undefined
): RemoteFileBrowserListing {
  // Cache listings per picker so repeated segment resolution can reuse successful remote reads.
  const listingCacheRef = useRef<Map<string, BrowseResult>>(new Map())
  // Resolve the remote home once rather than guessing a host path.
  const homePathRef = useRef<string | null>(null)

  const fetchListing = useCallback(
    async (dirPath: string): Promise<BrowseResult> => {
      const cached = listingCacheRef.current.get(dirPath)
      if (cached) {
        return cached
      }
      const result = await browseRemoteHostDirectory({
        dirPath: exactHostBrowsePath(dirPath),
        targetId,
        runtimeEnvironmentId
      })
      listingCacheRef.current.set(result.resolvedPath, result)
      // Cache requested aliases too so repeated home/relative requests reuse the resolved listing.
      if (dirPath !== result.resolvedPath) {
        listingCacheRef.current.set(dirPath, result)
      }
      return result
    },
    [runtimeEnvironmentId, targetId]
  )

  return { fetchListing, homePathRef }
}
