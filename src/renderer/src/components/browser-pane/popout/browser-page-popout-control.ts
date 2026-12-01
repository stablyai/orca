import { useAppStore } from '@/store/index'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { discardPersistentWebview, webviewRegistry } from '../host-guest/webview-registry'
import { replacePersistentWebview } from '../host-guest/browser-webview-disposal'

/** Frees the page's main-window guest; a successful discard keeps its back/forward history for the popout. */
export async function releaseMainWindowGuest(pageId: string): Promise<void> {
  const webview = webviewRegistry.get(pageId)
  if (webview) {
    try {
      discardPersistentWebview(pageId, webview, webview.getWebContentsId())
    } catch {
      // A guest that never attached has no history to keep.
    }
  }
  await replacePersistentWebview(pageId)
}

/** Marking the page hands it off; BrowserPopoutCoordinator releases the guest once its pane has unmounted. */
export function openBrowserPageInSeparateWindow(pageId: string): void {
  const api = window.api.browserPopout
  if (!api) {
    return
  }
  const state = useAppStore.getState()
  if (state.browserPoppedOutPageIds[pageId]) {
    void api.open(pageId)
    return
  }
  state.setBrowserPagePoppedOut(pageId, true)
}

export function returnBrowserPageFromSeparateWindow(pageId: string): void {
  void window.api.browserPopout?.close(pageId)
}

/** Only local web pages can move; client-hosted, stream-remote and doc pages stay in their tab. */
export function canPopOutBrowserPage(
  page: { docLocation?: unknown; browserRuntimeEnvironmentId?: string | null } | null
): boolean {
  return Boolean(page && !page.docLocation && !page.browserRuntimeEnvironmentId)
}

/** The popout renderer itself; its pages are already in a window of their own. */
export function isBrowserPopoutRenderer(): boolean {
  return (
    typeof window !== 'undefined' && window.location?.pathname?.endsWith('/browser-popout.html')
  )
}

/** Null hides "Open in separate window" where the host cannot run it. */
export function getOpenInSeparateWindowAction(pageId: string): (() => void) | null {
  if (!window.api.browserPopout || isWebClientLocation() || isBrowserPopoutRenderer()) {
    return null
  }
  return () => openBrowserPageInSeparateWindow(pageId)
}
