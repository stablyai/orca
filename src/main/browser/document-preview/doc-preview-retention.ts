import { parseDocPreviewUrl } from '../../../shared/document-preview/doc-preview-scheme'
import {
  readBrowserGuestDiscardProtection,
  refreshBrowserGuestDiscardProtection
} from '../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { readBrowserGuestSemanticVisibility } from '../guest-lifecycle/manager/registration/browser-guest-idle-protection'
import { getDocPreviewGrant, resolveDocPreviewTargetPath } from './doc-preview-grant-registry'

export async function canReleaseDocPreview(guest: Electron.WebContents): Promise<boolean> {
  return (
    (await refreshBrowserGuestDiscardProtection(guest)) &&
    !guest.isDestroyed() &&
    !guest.isLoading() &&
    !guest.isBeingCaptured() &&
    !guest.isDevToolsOpened() &&
    readBrowserGuestDiscardProtection(guest).reason === 'url'
  )
}

async function readRevision(url: string, signal: AbortSignal): Promise<string | null> {
  const target = parseDocPreviewUrl(url)
  const grant = target && getDocPreviewGrant(target.grantId)
  if (!target || !grant || grant.owner.fileAccess) {
    return null
  }
  const relativePath = target.relativePath || grant.entryRelativePath
  if (!resolveDocPreviewTargetPath(grant, relativePath)) {
    return null
  }
  const { environmentId, worktreeSelector: worktree } = grant.owner
  const { statRemotePreviewFile } = await import('../../media/remote-file-preview-reader')
  const { mtime, size } = await statRemotePreviewFile(
    { environmentId, worktree, relativePath },
    signal,
    { background: true }
  )
  return `${mtime}:${size}`
}

type PreviewDocument = {
  url: string
  controller: AbortController
  revision: Promise<string | null>
  reveal?: AbortController
}

const documents = new WeakMap<Electron.WebContents, PreviewDocument>()

export function trackDocPreviewCommit(guest: Electron.WebContents, url: string | null): void {
  const previous = documents.get(guest)
  previous?.controller.abort()
  previous?.reveal?.abort()
  if (!url) {
    documents.delete(guest)
    return
  }
  const controller = new AbortController()
  documents.set(guest, {
    url: url.split('#', 1)[0],
    controller,
    revision: readRevision(url, controller.signal).catch(() => null)
  })
}

// A worktree switch used to re-read the file. Refresh only changed documents without unsaved input.
export function trackDocPreviewVisibility(
  guest: Electron.WebContents,
  visible: boolean | null
): void {
  const document = documents.get(guest)
  if (!document) {
    return
  }
  document.reveal?.abort()
  if (!visible || readBrowserGuestSemanticVisibility(guest) !== false) {
    return
  }
  const controller = new AbortController()
  document.reveal = controller
  const { signal } = controller
  const { url, revision } = document
  void revision
    .then(async (before) => {
      if (!before || signal.aborted) {
        return
      }
      const after = await readRevision(url, signal)
      if (
        after &&
        before !== after &&
        !signal.aborted &&
        (await canReleaseDocPreview(guest)) &&
        !signal.aborted &&
        guest.getURL().split('#', 1)[0] === url
      ) {
        guest.reload()
      }
    })
    .catch(() => {})
}
