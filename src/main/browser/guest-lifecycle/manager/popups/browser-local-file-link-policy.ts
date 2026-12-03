import { readGuestLocalFileRoot } from '../../../sessions/requests/browser-session-request-gate'
import {
  isFileUrlInsideFolder,
  isFileUrlInsideFolderByPath
} from '../../../sessions/partition-policies/browser-session-file-protocol-guard'

// Web pages must not reach the filesystem; a local page may link only within its tab's local root.
// Path-only: same-tab loads get the realpath check from the session guard.
export function isLocalFileLinkFromLocalPage(guest: Electron.WebContents, url: string): boolean {
  if (!url.startsWith('file:')) {
    return false
  }
  const root = readGuestLocalFileRoot(guest)
  return root !== null && isFileUrlInsideFolderByPath(root, url)
}

/** Adds the realpath check for loads the session guard won't see as page-started (new tabs). */
export async function isCanonicalLocalFileLinkFromLocalPage(
  guest: Electron.WebContents,
  url: string
): Promise<boolean> {
  const root = isLocalFileLinkFromLocalPage(guest, url) ? readGuestLocalFileRoot(guest) : null
  return root !== null && isFileUrlInsideFolder(root, url)
}

/** The new tab loads without an initiator, so resolve symlinks before it opens; report a rejection. */
export function openLocalFileLinkAfterCheck(
  guest: Electron.WebContents,
  url: string,
  open: () => void,
  reportBlocked: () => void
): void {
  void isCanonicalLocalFileLinkFromLocalPage(guest, url).then((inside) => {
    if (guest.isDestroyed()) {
      return
    }
    if (inside) {
      open()
    } else {
      reportBlocked()
    }
  })
}
