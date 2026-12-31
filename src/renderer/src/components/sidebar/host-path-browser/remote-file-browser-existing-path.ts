import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import {
  isDrivePath,
  isUncBrowsePath,
  parentHostBrowsePath
} from '#shared/file-access/host-browse-paths'
import type { BrowseResult, FetchListing } from './use-remote-file-browser-listing'

// Each step can be a remote round trip, so a deep missing path jumps to home.
const MAX_PARENT_ATTEMPTS = 3
const UNC_PARENT_BUDGET_MS = 2_000

// Node, POSIX ls and PowerShell, in that order.
const MISSING_DIRECTORY_ERROR = /ENOENT:|no such file|cannot find (?:path|drive)/i

function parentBrowsePath(path: string, unc: boolean): string {
  // Windows hosts accept ~\ paths, which host-browse-paths treats as posix.
  return path.startsWith('~\\')
    ? path.replace(/[\\/]+[^\\/]*[\\/]*$/, '')
    : parentHostBrowsePath(path, unc || isDrivePath(path) ? 'win32' : 'posix')
}

/** Lists the folder or, when it is missing, its nearest existing parent or home. */
export async function fetchExistingBrowseListing(
  dirPath: string,
  fetchListing: FetchListing
): Promise<{ listing: BrowseResult; listedPath: string }> {
  let missingError: unknown
  async function tryListing(listedPath: string, signal?: AbortSignal) {
    try {
      const listing = await waitForPromiseWithSignal(fetchListing(listedPath), signal)
      return { listing, listedPath }
    } catch (error) {
      if (isAbortSignalReason(signal, error)) {
        return null
      }
      if (!MISSING_DIRECTORY_ERROR.test(String(error))) {
        throw error
      }
      missingError ??= error
      return null
    }
  }

  const initial = await tryListing(dirPath)
  if (initial) {
    return initial
  }
  if (dirPath === '~') {
    throw missingError
  }

  // A missing //tmp/folder may be POSIX. Ask the host via the home listing and reuse it below.
  const share = isUncBrowsePath(dirPath) && !/^[\\/]{2}[?.][\\/]/.test(dirPath)
  const home = share && dirPath.startsWith('//') ? tryListing('~') : undefined
  // If home is inaccessible, keep the old parent walk and surface that error only if we need home.
  const unc = share && (!home || (await home.catch(() => null))?.listing.pathFlavor === 'win32')
  // Bounds waits on a disconnected share. SSH hosts spell shares with // and can need longer.
  const signal = unc && !home ? AbortSignal.timeout(UNC_PARENT_BUDGET_MS) : undefined
  let path = dirPath
  for (let i = 0; i < MAX_PARENT_ATTEMPTS && !signal?.aborted; i++) {
    const parent = parentBrowsePath(path, unc)
    if (parent === path || parent === '~' || (unc && parent === '/')) {
      break
    }
    const result = await tryListing(parent, signal)
    if (result) {
      return result
    }
    path = parent
  }
  const fallback = await (home ?? tryListing('~'))
  if (fallback) {
    return fallback
  }
  throw missingError
}
