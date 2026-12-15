import { readGuestLocalFileRoot } from '../../../sessions/requests/browser-session-request-gate'
import {
  isFileUrlInsideFolderByPath,
  resolveFileUrlInsideFolder
} from '../../../sessions/partition-policies/browser-session-file-protocol-guard'

// Web pages must not reach the filesystem; a local page may link only within its tab's local root.
// Path-only: same-tab loads get the realpath check from the session guard.
export function isLocalFileLinkFromLocalPage(guest: Electron.WebContents, url: string): boolean {
  if (!/^file:/i.test(url)) {
    return false
  }
  const root = readGuestLocalFileRoot(guest)
  return root !== null && isFileUrlInsideFolderByPath(root, url)
}

/**
 * New tabs and downloads load without an initiator, so the session guard can't check them:
 * resolve symlinks first and act on the canonical URL, or report a rejection. Nothing happens if
 * the guest's root or owner changed while the check ran.
 */
export async function openLocalFileLinkAfterCheck(
  guest: Electron.WebContents,
  url: string,
  actions: {
    open: (canonicalUrl: string) => void
    reportBlocked: () => void
    isOwnerCurrent: () => boolean
  }
): Promise<void> {
  const root = isLocalFileLinkFromLocalPage(guest, url) ? readGuestLocalFileRoot(guest) : null
  const canonicalUrl = root === null ? null : await resolveFileUrlInsideFolder(root, url)
  if (guest.isDestroyed() || readGuestLocalFileRoot(guest) !== root || !actions.isOwnerCurrent()) {
    return
  }
  if (canonicalUrl) {
    actions.open(canonicalUrl)
  } else {
    actions.reportBlocked()
  }
}
