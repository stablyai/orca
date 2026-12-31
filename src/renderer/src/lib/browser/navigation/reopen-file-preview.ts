import { isEntryDocPreviewUrl } from '../documents/doc-preview-host-readiness'
import { browserAnnotatePages } from '../guest/browser-annotate-pages'
import { browserGuestActivity } from '../guest/browser-guest-activity'
import {
  cachedBrowserGuestMetadata,
  issueBrowserGuestNavigation
} from '../guest/browser-guest-metadata-cache'
import { webviewRegistry } from '../guest/webview-registry'
import type { BrowserLinkDestination } from './browser-link-destination'

type DocumentPreview = {
  webview: Electron.WebviewTag | null
  entryUrl?: string
  currentUrl: string
  reload: () => void
  failed: boolean
  ready: boolean
}

const documentPreviews = new Map<string, () => DocumentPreview>()

export function registerDocumentPreview(pageId: string, read: () => DocumentPreview): () => void {
  documentPreviews.set(pageId, read)
  return () => {
    if (documentPreviews.get(pageId) === read) {
      documentPreviews.delete(pageId)
    }
  }
}

export function reopenFilePreview(
  pageId: string,
  resource: BrowserLinkDestination['resource']
): void {
  // Drawings and unsent comments live outside the guest's edit observer.
  if (browserAnnotatePages.has(pageId)) {
    return
  }
  const guest = webviewRegistry.get(pageId)
  const activity = browserGuestActivity.get(pageId)
  // Files are protected by URL even when clean. Edits and missing reports must veto navigation.
  if (
    guest &&
    (activity?.webview !== guest ||
      activity.protection !== 'protected' ||
      activity.protectionReason !== 'url')
  ) {
    return
  }
  try {
    if (resource.kind === 'local-file' && guest) {
      const page = cachedBrowserGuestMetadata(guest)
      if (
        page?.browserPageId === pageId &&
        page.url === resource.url &&
        !page.loading &&
        !page.errorPage &&
        !page.loadError
      ) {
        issueBrowserGuestNavigation(guest, (view) => view.reloadIgnoringCache())
      }
    } else if (resource.kind === 'document') {
      const doc = documentPreviews.get(pageId)?.()
      if (!doc || doc.webview !== (guest ?? null)) {
        return
      }
      // Another page may hold text it never reported, so only the linked page is refreshed.
      const showsLinkedPage =
        doc.ready &&
        doc.entryUrl !== undefined &&
        isEntryDocPreviewUrl(doc.currentUrl, doc.entryUrl)
      if (doc.failed || showsLinkedPage) {
        doc.reload()
      }
    }
  } catch {
    // The guest can detach during activation. Leave recovery to the pane.
  }
}
