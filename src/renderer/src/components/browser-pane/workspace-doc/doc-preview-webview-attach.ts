import { DOC_PREVIEW_PARTITION } from '../../../../../shared/document-preview/doc-preview-scheme'
import { publishNativeChatVisualGuestTheme } from '@/components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher'
import { ORCA_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE } from '../../../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
import {
  moveFocusToRendererBeforeWebviewDetach,
  registerPersistentWebview,
  unregisterPersistentWebview,
  webviewRegistry
} from '@/lib/browser/guest/webview-registry'
import { reportBrowserGuestVisibility } from '@/lib/browser/guest/browser-guest-activity'
import { enableBrowserPinchZoom } from '@/components/browser-pane/host-guest/viewport/browser-pinch-zoom'
import { isPageDocumentNavigationStart } from '@/components/browser-pane/host-guest/lifecycle/browser-page-webview-navigation-handlers'

export function attachDocPreviewWebview({
  previewId,
  container,
  url,
  ariaLabel,
  onLoadStarted,
  onLoadStopped,
  onLoadFailed,
  onRenderProcessGone,
  onNavigated,
  onDocumentCommitted,
  onInPageNavigated,
  onMainFrameHttpStatus,
  onTitleUpdated,
  onViewportMessage
}: {
  previewId: string
  container: HTMLDivElement
  url: string
  ariaLabel: string
  onLoadStarted: (url: string) => void
  onLoadStopped: () => void
  onLoadFailed: (event: Electron.DidFailLoadEvent) => void
  onRenderProcessGone: () => void
  onNavigated: () => void
  /** Main-frame document commits only; subframe loads and fragment changes keep the document. */
  onDocumentCommitted: (event: Electron.DidNavigateEvent) => void
  onInPageNavigated?: (event: Electron.DidNavigateInPageEvent) => void
  onMainFrameHttpStatus?: (httpResponseCode: number, url: string) => void
  onTitleUpdated: (event: Electron.PageTitleUpdatedEvent) => void
  onViewportMessage: (event: { message?: string }) => void
}): { webview: Electron.WebviewTag; detach: () => void; reload: () => void } {
  const webview = document.createElement('webview') as Electron.WebviewTag
  // Trusted link clicks are intercepted by preload; target=_blank needs no popup permission.
  webview.setAttribute('partition', DOC_PREVIEW_PARTITION)
  // Why opaque: Chromium paints its dark canvas for dark-scheme documents (JSON, text) only then.
  webview.setAttribute('webpreferences', ORCA_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE)
  webview.setAttribute('aria-label', ariaLabel)
  webview.style.display = 'flex'
  webview.style.width = '100%'
  webview.style.height = '100%'
  webview.style.border = 'none'
  // Why not did-start-loading: it also fires for iframe loads, so lazy frames would re-cover the page.
  const onNavigationStarted = (event: Electron.DidStartNavigationEvent): void => {
    if (isPageDocumentNavigationStart(event)) {
      onLoadStarted(event.url)
    }
  }
  const onFrameNavigated = (event: Electron.DidFrameNavigateEvent): void => {
    if (event.isMainFrame && typeof event.httpResponseCode === 'number') {
      onMainFrameHttpStatus?.(event.httpResponseCode, event.url)
    }
  }
  const onInPageNavigate = (event: Electron.DidNavigateInPageEvent): void => {
    onNavigated()
    if (event.isMainFrame === true) {
      onInPageNavigated?.(event)
    }
  }
  // A remote grant can finish while hidden, before getWebContentsId is available.
  const onReady = (): void => reportBrowserGuestVisibility(previewId)
  webview.addEventListener('dom-ready', onReady)
  webview.addEventListener('did-start-navigation', onNavigationStarted)
  webview.addEventListener('did-stop-loading', onLoadStopped)
  webview.addEventListener('did-fail-load', onLoadFailed)
  webview.addEventListener('render-process-gone', onRenderProcessGone)
  // Track both sibling-document navigation and fragment history for Back/Forward.
  webview.addEventListener('did-navigate', onNavigated)
  webview.addEventListener('did-navigate-in-page', onInPageNavigate)
  webview.addEventListener('did-navigate', onDocumentCommitted)
  webview.addEventListener('did-frame-navigate', onFrameNavigated)
  // Let document titles name the tab while keeping the internal grant origin hidden.
  webview.addEventListener('page-title-updated', onTitleUpdated)
  webview.addEventListener('console-message', onViewportMessage)
  enableBrowserPinchZoom(webview)
  // Register before append so a guest attached mid-drag cannot swallow the pointer stream.
  registerPersistentWebview(previewId, webview)
  publishNativeChatVisualGuestTheme()
  container.appendChild(webview)
  webview.setAttribute('src', url)

  return {
    webview,
    detach: () => {
      webview.removeEventListener('dom-ready', onReady)
      webview.removeEventListener('did-start-navigation', onNavigationStarted)
      webview.removeEventListener('did-stop-loading', onLoadStopped)
      webview.removeEventListener('did-fail-load', onLoadFailed)
      webview.removeEventListener('render-process-gone', onRenderProcessGone)
      webview.removeEventListener('did-navigate', onNavigated)
      webview.removeEventListener('did-navigate-in-page', onInPageNavigate)
      webview.removeEventListener('did-navigate', onDocumentCommitted)
      webview.removeEventListener('did-frame-navigate', onFrameNavigated)
      webview.removeEventListener('page-title-updated', onTitleUpdated)
      webview.removeEventListener('console-message', onViewportMessage)
      moveFocusToRendererBeforeWebviewDetach(webview)
      webview.remove()
      if (webviewRegistry.get(previewId) === webview) {
        unregisterPersistentWebview(previewId)
      }
    },
    // Why: the protocol handler answers with no-store, so a reload re-reads the workspace disk.
    reload: () => {
      try {
        webview.reload()
      } catch {
        webview.setAttribute('src', url)
      }
    }
  }
}
