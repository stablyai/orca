import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { parseDocPreviewUrl } from '#shared/document-preview/doc-preview-scheme'
import {
  readBrowserGuestDiscardProtection,
  refreshBrowserGuestDiscardProtection
} from '../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { readBrowserGuestSemanticVisibility } from '../guest-lifecycle/manager/registration/browser-guest-idle-protection'
import {
  getDocPreviewGrant,
  onDocPreviewGrantRevoked,
  resolveDocPreviewTargetPath,
  toRuntimeWorktreeRelativePath
} from './doc-preview-grant-registry'

const MAX_TRACKED_SUBRESOURCES = 16
const MAX_REVEAL_STAT_CONCURRENCY = 4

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

async function readRevisionForPath(
  grantId: string,
  relativePath: string,
  signal: AbortSignal
): Promise<string | null> {
  const grant = getDocPreviewGrant(grantId)
  if (!grant || grant.owner.fileAccess) {
    return null
  }
  const absolutePath = resolveDocPreviewTargetPath(grant, relativePath)
  if (!absolutePath) {
    return null
  }
  const worktreeRelativePath = toRuntimeWorktreeRelativePath(grant.owner.worktreeRoot, absolutePath)
  if (!worktreeRelativePath) {
    return null
  }
  const { environmentId, worktreeSelector: worktree } = grant.owner
  const { statRemotePreviewFile } = await import('../../media/remote-file-preview-reader')
  const { mtime, size } = await statRemotePreviewFile(
    { environmentId, worktree, relativePath: worktreeRelativePath },
    signal,
    { background: true }
  )
  return `${mtime}:${size}`
}

type PreviewDocument = {
  url: string
  grantId: string
  relativePath: string
  controller: AbortController
  revision: Promise<string | null>
  subresources: Map<string, Promise<string | null>>
  reveal?: AbortController
}

const documents = new WeakMap<Electron.WebContents, PreviewDocument>()
const documentsByGrantId = new Map<string, PreviewDocument>()

onDocPreviewGrantRevoked((grant) => {
  const document = documentsByGrantId.get(grant.id)
  if (!document) {
    return
  }
  documentsByGrantId.delete(grant.id)
  document.controller.abort()
  document.reveal?.abort()
})

function forgetDocument(guest: Electron.WebContents): void {
  const previous = documents.get(guest)
  if (!previous) {
    return
  }
  documents.delete(guest)
  previous.controller.abort()
  previous.reveal?.abort()
  if (documentsByGrantId.get(previous.grantId) === previous) {
    documentsByGrantId.delete(previous.grantId)
  }
}

export function trackDocPreviewCommit(guest: Electron.WebContents, url: string | null): void {
  forgetDocument(guest)
  if (!url) {
    return
  }
  const target = parseDocPreviewUrl(url)
  const grant = target && getDocPreviewGrant(target.grantId)
  if (!target || !grant || grant.owner.fileAccess) {
    return
  }
  const relativePath = target.relativePath || grant.entryRelativePath
  const controller = new AbortController()
  const document: PreviewDocument = {
    url: url.split('#', 1)[0],
    grantId: grant.id,
    relativePath,
    controller,
    revision: readRevisionForPath(grant.id, relativePath, controller.signal).catch(() => null),
    subresources: new Map()
  }
  documents.set(guest, document)
  documentsByGrantId.set(grant.id, document)
}

/** Track a bounded set of local subresources served under the committed document's grant. */
export function trackDocPreviewSubresource(grantId: string, relativePath: string): void {
  const document = documentsByGrantId.get(grantId)
  if (
    !document ||
    document.controller.signal.aborted ||
    !relativePath ||
    relativePath === document.relativePath ||
    (!document.subresources.has(relativePath) &&
      document.subresources.size >= MAX_TRACKED_SUBRESOURCES)
  ) {
    return
  }
  // Refresh the baseline when a page re-fetches a subresource so live polls don't trigger reloads.
  const revision = readRevisionForPath(grantId, relativePath, document.controller.signal)
    .catch(() => null)
    .then((value) => {
      if (value === null && document.subresources.get(relativePath) === revision) {
        document.subresources.delete(relativePath)
      }
      return value
    })
  document.subresources.set(relativePath, revision)
}

async function hasChangedTrackedResource(
  document: PreviewDocument,
  signal: AbortSignal
): Promise<boolean> {
  const entries: [string, Promise<string | null>][] = [
    [document.relativePath, document.revision],
    ...document.subresources.entries()
  ]
  if (signal.aborted || entries.length === 0) {
    return false
  }
  let changed = false
  await forEachWithConcurrency(
    entries,
    MAX_REVEAL_STAT_CONCURRENCY,
    async ([relativePath, beforePromise]) => {
      if (changed || signal.aborted) {
        return
      }
      const before = await beforePromise
      if (!before || changed || signal.aborted) {
        return
      }
      const after = await readRevisionForPath(document.grantId, relativePath, signal).catch(
        () => null
      )
      const baselineCurrent =
        relativePath === document.relativePath ||
        document.subresources.get(relativePath) === beforePromise
      if (after && after !== before && baselineCurrent && !signal.aborted) {
        changed = true
      }
    }
  )
  return changed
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
  const { url } = document
  void hasChangedTrackedResource(document, signal)
    .then(async (changed) => {
      if (
        changed &&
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
