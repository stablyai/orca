import { useCallback, useRef, type RefObject } from 'react'
import { browseRemoteHostDirectory } from '@/runtime/files/reads/runtime-remote-directory-browser'
import type { DirEntry } from './remote-file-browser-entry-actions'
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
  forgetListings: () => void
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
      // A read that outlives forgetListings must not refill the new cache.
      const cache = listingCacheRef.current
      const cached = cache.get(dirPath)
      if (cached) {
        return cached
      }
      const result = await browseRemoteHostDirectory({ dirPath, targetId, runtimeEnvironmentId })
      cache.set(result.resolvedPath, result)
      // Cache requested aliases too so repeated home/relative requests reuse the resolved listing.
      if (dirPath !== result.resolvedPath) {
        cache.set(dirPath, result)
      }
      return result
    },
    [runtimeEnvironmentId, targetId]
  )

  const forgetListings = useCallback(() => {
    listingCacheRef.current = new Map()
  }, [])

  return { fetchListing, homePathRef, forgetListings }
}
