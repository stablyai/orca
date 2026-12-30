import type { BrowserClientPageRetiredGuest } from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { retireBrowserGuestMetadata } from '@/lib/browser/guest/browser-guest-metadata-cache'
import { forgetBrowserClientPageGuestActivity } from './browser-client-page-paint-retention'
import {
  hasBrowserClientPageAttachedGuest,
  readBrowserClientPageAttachedGuestId
} from './browser-client-page-retained-elements'
import type { BrowserClientRetainedRendererPage as RetainedPage } from './browser-client-page-retained-state'

export function observeRetiredBrowserClientPageGuest(
  page: RetainedPage
): BrowserClientPageRetiredGuest {
  return page.webContentsId !== null
    ? { status: 'retiring', webContentsId: page.webContentsId }
    : { status: 'unknown' }
}

export function retireBrowserClientRetainedRendererPage(
  page: RetainedPage | undefined,
  disconnect: (page: RetainedPage) => void,
  release: (page: RetainedPage) => void
): BrowserClientPageRetiredGuest {
  if (!page) {
    return { status: 'absent' }
  }
  if (page.status === 'retiring') {
    return observeRetiredBrowserClientPageGuest(page)
  }
  const wasAttaching = page.status === 'attaching'
  page.releasePreparation()
  page.status = 'retiring'
  clearTimeout(page.attachTimer)
  if (wasAttaching) {
    page.rejectMount(new Error('browser_client_page_renderer_page_retired'))
  }
  disconnect(page)
  if (
    wasAttaching &&
    !page.attachmentObserved &&
    page.webContentsId === null &&
    !hasBrowserClientPageAttachedGuest(page.webview)
  ) {
    release(page)
    return { status: 'absent' }
  }
  return observeRetiredBrowserClientPageGuest(page)
}

export function disconnectBrowserClientRetainedRendererPage(
  page: RetainedPage,
  pages: Iterable<RetainedPage>
): void {
  // Capture guest ID before DOM removal clears the webview's guest binding.
  page.webContentsId ??= readBrowserClientPageAttachedGuestId(page.webview)
  retireBrowserGuestMetadata(page.webview, page.webContentsId)
  forgetBrowserClientPageGuestActivity(page, pages)
  // Registry disposal or guest loss may precede pane detach; stop rect reads for the disconnected host now.
  page.visibleAttachment?.stopTrackingViewport()
  page.visibleAttachment = null
  page.webview.remove()
  page.host.remove()
}

export function releaseBrowserClientRetainedRendererPage(page: RetainedPage): void {
  clearTimeout(page.attachTimer)
  page.releasePreparation()
  page.releaseDragPassthroughSurface()
  page.releasePaintRetention()
  page.visibleAttachment?.stopTrackingViewport()
  page.webview.removeEventListener('did-attach', page.onAttached)
  page.webview.removeEventListener('destroyed', page.onDestroyed)
  page.webview.removeEventListener('render-process-gone', page.onRendererGone)
  page.webview.removeEventListener('load-commit', page.onLoadCommit)
  page.visibleAttachment = null
  page.webview.remove()
  page.host.remove()
}
