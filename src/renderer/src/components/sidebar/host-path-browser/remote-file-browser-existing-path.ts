import {
  isDrivePath,
  isUncBrowsePath,
  parentHostBrowsePath
} from '#shared/file-access/host-browse-paths'
import type { BrowseResult, FetchListing } from './use-remote-file-browser-listing'

// Each step can be a remote round trip, so a deep missing path jumps to home.
const MAX_PARENT_ATTEMPTS = 3

// Node, POSIX ls and PowerShell, in that order.
const MISSING_DIRECTORY_ERROR = /ENOENT:|no such file|cannot find (?:path|drive)/i

function parentBrowsePath(path: string): string {
  // Windows hosts accept ~\ paths, which host-browse-paths treats as posix.
  return path.startsWith('~\\')
    ? path.replace(/[\\/]+[^\\/]*[\\/]*$/, '')
    : parentHostBrowsePath(path, isDrivePath(path) || isUncBrowsePath(path) ? 'win32' : 'posix')
}

function fallbackBrowsePaths(dirPath: string): string[] {
  const paths: string[] = []
  let path = dirPath
  while (path !== '~' && paths.length < MAX_PARENT_ATTEMPTS) {
    const parent = parentBrowsePath(path)
    if (parent === path) {
      break
    }
    paths.push(parent)
    path = parent
  }
  return path === '~' ? paths : [...paths, '~']
}

/** Lists the folder or, when it is missing, its nearest existing parent or home. */
export async function fetchExistingBrowseListing(
  dirPath: string,
  fetchListing: FetchListing
): Promise<{ listing: BrowseResult; listedPath: string }> {
  let missingError: unknown
  for (const listedPath of [dirPath, ...fallbackBrowsePaths(dirPath)]) {
    try {
      return { listing: await fetchListing(listedPath), listedPath }
    } catch (error) {
      if (!MISSING_DIRECTORY_ERROR.test(String(error))) {
        throw error
      }
      missingError ??= error
    }
  }
  throw missingError
}
