import type { MutableRefObject } from 'react'
import { issueBrowserGuestNavigation } from '../metadata/browser-guest-metadata-cache'
import { webviewRegistry } from '../webview-registry'
import { takeKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'

export const failedBrowserPageAttachments = new Map<string, string>()
const issuedMarkers = new WeakMap<Electron.WebviewTag, string>()
const failureHandlersByWebview = new WeakMap<Electron.WebviewTag, () => void>()
let attachFailedSubscriptionInstalled = false

function notifyWebviewAttachFailure(pageId: string, webview: Electron.WebviewTag): void {
  if (webviewRegistry.get(pageId) !== webview) {
    return
  }
  delete webview.dataset.orcaAttachWaiting
  delete webview.dataset.orcaAttachRequestedUrl
  delete webview.dataset.orcaAttachPending
  delete webview.dataset.orcaAttachMarker
  failedBrowserPageAttachments.set(pageId, webview.getAttribute('partition') ?? '')
  if (webview.isConnected) {
    failureHandlersByWebview.get(webview)?.()
  }
}

function ensureMainAttachFailedSubscription(): void {
  if (attachFailedSubscriptionInstalled || typeof window === 'undefined') {
    return
  }
  const subscribe = window.api?.browser?.onPageAttachFailed
  if (typeof subscribe !== 'function') {
    return
  }
  attachFailedSubscriptionInstalled = true
  subscribe(({ browserPageId, attachToken, webContentsId }) => {
    const webview = webviewRegistry.get(browserPageId)
    if (
      !webview ||
      issuedMarkers.get(webview) !== `data:text/html,orca-browser-attach-${attachToken}`
    ) {
      return
    }
    if (webContentsId !== undefined && webview.isConnected) {
      try {
        if (webview.getWebContentsId() !== webContentsId) {
          return
        }
      } catch {
        // The marker still identifies this guest while Electron finishes attaching it.
      }
    }
    issuedMarkers.delete(webview)
    notifyWebviewAttachFailure(browserPageId, webview)
  })
}

/** Binds the currently mounted failure handler for a persistent webview; returns an unbind cleanup. */
export function bindBrowserPageDeferredAttachFailureHandler(
  webview: Electron.WebviewTag,
  onFailed: () => void
): () => void {
  ensureMainAttachFailedSubscription()
  failureHandlersByWebview.set(webview, onFailed)
  return () => {
    if (failureHandlersByWebview.get(webview) === onFailed) {
      failureHandlersByWebview.delete(webview)
    }
  }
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
  retry = false
}: {
  webview: Electron.WebviewTag
  browserTabId: string
  initialUrl: string
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  retry?: boolean
}): void {
  ensureMainAttachFailedSubscription()
  webview.dataset.orcaAttachWaiting = 'true'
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
      issuedMarkers.set(webview, marker)
      delete webview.dataset.orcaAttachWaiting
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
      notifyWebviewAttachFailure(browserTabId, webview)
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

/** Handles non-initial remounts: replays parked markers or settles/recovers an active guest. */
export function resumeMountedBrowserPageAttach(args: {
  webview: Electron.WebviewTag
  isPaintable: boolean
  isRendererRecoveryPending: boolean
  onRecoverRenderer: () => void
  onValidateAfterResume: () => void
}): void {
  if (args.webview.dataset.orcaAttachMarker) {
    resumeParkedBrowserPageAttach(args.webview)
  } else if (args.isPaintable && !isBrowserPageAttachWaiting(args.webview)) {
    settleParkedBrowserPageAttach(args.webview)
    if (args.isRendererRecoveryPending) {
      args.onRecoverRenderer()
    } else {
      args.onValidateAfterResume()
    }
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
