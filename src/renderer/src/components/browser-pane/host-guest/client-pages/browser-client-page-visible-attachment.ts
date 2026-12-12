import { registerWebviewDragPassthroughSurface } from '../drag/webview-drag-passthrough'
import { retainWebviewDragListeners } from '../webview-registry'
import { registerBrowserClientPagePositionSync } from '../viewport/browser-client-page-position-driver'
import { syncBrowserClientPagePaintRetention } from './browser-client-page-paint-retention'
import type { BrowserClientPageRendererIdentity as RendererPageIdentity } from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import type { BrowserClientRetainedRendererPage as RetainedPage } from './browser-client-page-retained-state'

export type BrowserClientPageVisibleAttachment = {
  webview: Electron.WebviewTag
  nextMetadataRevision(): number
  detach(): void
}

export function findBrowserClientRetainedPageForAttachment(
  pages: Map<string, RetainedPage>,
  identity: Pick<RendererPageIdentity, 'browserPageId' | 'pageHostGeneration'>
): RetainedPage | undefined {
  for (const page of pages.values()) {
    if (
      page.identity.browserPageId === identity.browserPageId &&
      page.identity.pageHostGeneration === identity.pageHostGeneration
    ) {
      return page
    }
  }
  return undefined
}

// Why newest: a profile switch keeps the old generation attached until its retire arrives.
export function findNewestAttachedBrowserClientRetainedPage(
  pages: Map<string, RetainedPage>,
  browserPageId: string
): RetainedPage | null {
  let newest: RetainedPage | null = null
  for (const page of pages.values()) {
    if (
      page.status === 'attached' &&
      page.identity.browserPageId === browserPageId &&
      (!newest || page.identity.pageHostGeneration > newest.identity.pageHostGeneration)
    ) {
      newest = page
    }
  }
  return newest
}

export function attachBrowserClientRetainedPage(
  page: RetainedPage | undefined,
  pages: Map<string, RetainedPage>,
  container: HTMLElement
): BrowserClientPageVisibleAttachment {
  if (!page || page.status !== 'attached') {
    throw new Error('browser_client_page_renderer_visible_page_unavailable')
  }
  if (page.visibleAttachment) {
    throw new Error('browser_client_page_renderer_visible_page_claimed')
  }
  if (!page.host.parentElement) {
    throw new Error('browser_client_page_renderer_retained_host_unavailable')
  }
  const attachment = { container, stopTrackingViewport: () => {} }
  page.visibleAttachment = attachment
  attachment.stopTrackingViewport = showRetainedHost(page, container)
  let detached = false
  return {
    webview: page.webview,
    nextMetadataRevision: () => {
      if (
        detached ||
        pages.get(page.key) !== page ||
        page.status !== 'attached' ||
        page.visibleAttachment !== attachment
      ) {
        throw new Error('browser_client_page_renderer_visible_page_detached')
      }
      if (page.metadataRevision >= Number.MAX_SAFE_INTEGER) {
        throw new Error('browser_client_page_metadata_revision_exhausted')
      }
      page.metadataRevision += 1
      return page.metadataRevision
    },
    detach: () => {
      if (detached) {
        return
      }
      detached = true
      attachment.stopTrackingViewport()
      if (
        pages.get(page.key) === page &&
        page.status === 'attached' &&
        page.visibleAttachment === attachment
      ) {
        page.visibleAttachment = null
        syncBrowserClientPagePaintRetention(page)
      }
    }
  }
}

/** Register the body-level host for drag passthrough; hidden creation and derived show state also cover enrollment mid-drag. */
export function enrolRetainedHostDragPassthrough(page: RetainedPage): () => void {
  const releaseSurface = registerWebviewDragPassthroughSurface(() =>
    syncBrowserClientPagePaintRetention(page)
  )
  const releaseListeners = retainWebviewDragListeners()
  return () => {
    releaseSurface()
    releaseListeners()
  }
}

function showRetainedHost(page: RetainedPage, container: HTMLElement): () => void {
  let stopped = false
  let syncFrame: number | null = null
  const syncViewportNow = (): void => {
    syncFrame = null
    if (!stopped) {
      syncBrowserClientPagePaintRetention(page)
    }
  }
  const scheduleSyncViewport = (): void => {
    if (stopped || syncFrame !== null) {
      return
    }
    if (typeof requestAnimationFrame === 'function') {
      syncFrame = requestAnimationFrame(syncViewportNow)
    } else {
      syncViewportNow()
    }
  }
  // Ignore scrolls inside unrelated sibling panes (sidebar, terminal, chat, diff).
  const onCaptureScroll = (event: Event): void => {
    const target = event.target
    if (target !== document && (!(target instanceof Node) || !target.contains(container))) {
      return
    }
    scheduleSyncViewport()
  }
  const observer =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleSyncViewport)
  observer?.observe(container)
  window.addEventListener('resize', scheduleSyncViewport)
  window.addEventListener('scroll', onCaptureScroll, { capture: true, passive: true })
  // Pane moves can fire no resize/scroll event; the shared position driver remeasures after layout changes.
  const releasePositionSync = registerBrowserClientPagePositionSync(syncViewportNow)
  syncViewportNow()
  // Idempotent: the registry releases a page it tears down, and the pane's own detach follows.
  return () => {
    if (stopped) {
      return
    }
    stopped = true
    if (syncFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(syncFrame)
      syncFrame = null
    }
    releasePositionSync()
    observer?.disconnect()
    window.removeEventListener('resize', scheduleSyncViewport)
    window.removeEventListener('scroll', onCaptureScroll, { capture: true })
  }
}
