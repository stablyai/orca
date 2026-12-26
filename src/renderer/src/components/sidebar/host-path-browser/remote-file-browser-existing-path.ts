import {
  isDrivePath,
  parentHostBrowsePath
} from '../../../../../shared/file-access/host-browse-paths'
import type { FilesystemPathFlavor } from '../../../../../shared/file-access/filesystem-path-flavor'
import type { BrowseResult } from './use-remote-file-browser-listing'

type FetchBrowseListing = (path: string) => Promise<BrowseResult>

// Remote browsers fail with Node errno text or the SSH shell's missing-directory wording.
function isMissingBrowseDirectoryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    message.includes('enoent: no such file or directory') ||
    message.includes('enotdir') ||
    message.includes('no such file') ||
    message.includes('not a directory') ||
    message.includes("can't cd") ||
    message.includes('cannot cd') ||
    message.includes('cannot find path') ||
    message.includes('does not exist')
  )
}

// Remote browsers accept Windows home-relative ~\ paths, which host-browse-paths treats as posix.
function parentBrowseFallbackPath(path: string, pathFlavor: FilesystemPathFlavor): string {
  if (path === '~') {
    return path
  }
  if (path.startsWith('~\\')) {
    const trimmed = path.replace(/[\\/]+$/, '')
    const sepIndex = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    if (sepIndex <= 1) {
      return '~'
    }
    return trimmed.slice(0, sepIndex).replace(/[\\/]+$/, '') || '~'
  }
  return parentHostBrowsePath(path, pathFlavor)
}

/** Opens the requested folder, or its nearest existing parent/home when that folder is missing. */
export async function fetchExistingBrowseListing(
  dirPath: string,
  fetchListing: FetchBrowseListing
): Promise<{ listing: BrowseResult; fromHome: boolean }> {
  try {
    return { listing: await fetchListing(dirPath), fromHome: dirPath === '~' }
  } catch (error) {
    if (!isMissingBrowseDirectoryError(error)) {
      throw error
    }
    const tried = new Set([dirPath])
    const pathFlavor: FilesystemPathFlavor = isDrivePath(dirPath) ? 'win32' : 'posix'
    let path = dirPath
    for (;;) {
      const parent = parentBrowseFallbackPath(path, pathFlavor)
      if (parent === path || tried.has(parent)) {
        break
      }
      tried.add(parent)
      path = parent
      try {
        return { listing: await fetchListing(parent), fromHome: parent === '~' }
      } catch (parentError) {
        if (!isMissingBrowseDirectoryError(parentError)) {
          throw parentError
        }
      }
    }
    if (!tried.has('~')) {
      try {
        return { listing: await fetchListing('~'), fromHome: true }
      } catch (homeError) {
        if (!isMissingBrowseDirectoryError(homeError)) {
          throw homeError
        }
      }
    }
    throw error
  }
}
