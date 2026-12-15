import type { MutableRefObject } from 'react'
import { issueBrowserGuestNavigation } from '../metadata/browser-guest-metadata-cache'
import { takeKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'

const failureHandlersByWebview = new WeakMap<Electron.WebviewTag, () => void>()

/** Binds the currently mounted failure handler for a persistent webview; returns an unbind cleanup. */
export function bindBrowserPageDeferredAttachFailureHandler(
  webview: Electron.WebviewTag,
  onFailed: () => void
): () => void {
  failureHandlersByWebview.set(webview, onFailed)
  return () => {
    if (failureHandlersByWebview.get(webview) === onFailed) {
      failureHandlersByWebview.delete(webview)
    }
  }
}

/** Consumes a deferred-attach failure that landed while this persistent webview was parked. */
export function consumeParkedBrowserPageAttachFailure(webview: Electron.WebviewTag): boolean {
  if (webview.dataset.orcaAttachFailed !== 'true') {
    return false
  }
  delete webview.dataset.orcaAttachFailed
  return true
}

/**
 * Attaches a new tab's page once main answers, which it does when the page's profile has started
 * its extensions: until then there is no guest, so nothing can make a request an extension loading
 * would drop, and Stop and Reload have nothing to act on (at most 5 s). An address entered
 * meanwhile is the one the page opens with.
 */
export function startBrowserPageDeferredAttach({
  webview,
  browserTabId,
  initialUrl,
  lastKnownWebviewUrlRef,
  retry = false,
  onFailed
}: {
  webview: Electron.WebviewTag
  browserTabId: string
  initialUrl: string
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  retry?: boolean
  onFailed: () => void
}): void {
  delete webview.dataset.orcaAttachFailed
  webview.dataset.orcaAttachWaiting = 'true'
  if (!failureHandlersByWebview.has(webview)) {
    failureHandlersByWebview.set(webview, onFailed)
  }
  const prepare = (url: string, first: boolean): Promise<string> =>
    window.api.browser.preparePageAttach({
      browserPageId: browserTabId,
      partition: webview.getAttribute('partition') ?? '',
      url,
      ...(first ? (retry ? { retry: true } : {}) : { waited: true })
    })
  // The first answer ends the page's one wait, so a newer address entered meanwhile opens at once.
  const prepareLatest = async (): Promise<string> => {
    let marker = await prepare(initialUrl, true)
    while (webview.dataset.orcaAttachRequestedUrl && webview.isConnected) {
      const requestedUrl = webview.dataset.orcaAttachRequestedUrl
      delete webview.dataset.orcaAttachRequestedUrl
      lastKnownWebviewUrlRef.current = redactKagiSessionToken(requestedUrl)
      marker = await prepare(
        takeKagiPrivateInitialNavigation(browserTabId, requestedUrl, requestedUrl),
        false
      )
    }
    delete webview.dataset.orcaAttachRequestedUrl
    return marker
  }
  void prepareLatest()
    .then((marker) => {
      delete webview.dataset.orcaAttachWaiting
      delete webview.dataset.orcaAttachFailed
      // Why not the component's ref: a workspace switch remounts this tab onto the same webview.
      if (webview.isConnected) {
        issueBrowserGuestNavigation(webview, () => {
          webview.src = marker
        })
      } else {
        webview.dataset.orcaAttachMarker = marker
      }
    })
    .catch(() => {
      delete webview.dataset.orcaAttachWaiting
      delete webview.dataset.orcaAttachRequestedUrl
      delete webview.dataset.orcaAttachPending
      const currentFailureHandler = failureHandlersByWebview.get(webview)
      if (currentFailureHandler && webview.isConnected) {
        currentFailureHandler()
      } else {
        webview.dataset.orcaAttachFailed = 'true'
      }
    })
}

/** Still waiting for its profile's extensions: no page to drive or validate yet. */
export function isBrowserPageAttachWaiting(webview: Electron.WebviewTag): boolean {
  return webview.dataset.orcaAttachWaiting !== undefined
}

/** A tab remounted after its wait ended while it was out of the document attaches now. */
export function resumeParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  const marker = webview.dataset.orcaAttachMarker
  delete webview.dataset.orcaAttachMarker
  if (marker) {
    issueBrowserGuestNavigation(webview, () => {
      webview.src = marker
    })
  }
}

/** Attached while parked: its first load may have finished with no listener bound to see it. */
export function settleParkedBrowserPageAttach(webview: Electron.WebviewTag): void {
  if (!webview.dataset.orcaAttachPending) {
    return
  }
  try {
    if (!webview.isLoading()) {
      delete webview.dataset.orcaAttachPending
    }
  } catch {
    // No guest attached yet.
  }
}
