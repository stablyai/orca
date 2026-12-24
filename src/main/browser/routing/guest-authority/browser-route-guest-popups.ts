import type { WebContents } from 'electron'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import {
  isBlankBrowserPopupUrl,
  normalizeBrowserPopupUrl,
  waitsForPopupOpener,
  type NewBrowserTabPopupRequest
} from '../../guest-lifecycle/popups/browser-popup-new-tab-intent'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import {
  trackBrowserGuestInputGesture,
  type BrowserGuestInputGesture
} from '../../guest-lifecycle/input/browser-guest-input-gesture'
import {
  registerBrowserRouteGuestPopup,
  releaseBrowserRouteGuestPopup
} from './browser-route-guest-popup-ownership'
import {
  ROUTE_POPUP_WINDOW_OPTIONS,
  type BrowserRouteGuestPopupController,
  type BrowserRouteGuestPopupDependencies,
  type BrowserRouteGuestPopupRequest as PopupRequest,
  type BrowserRouteGuestPopupWindow
} from './browser-route-guest-popup-window-options'
import {
  discardPopupChildWindow,
  openPopupWithOriginBar
} from '../../guest-lifecycle/popups/presentation/popup-origin-bar-window'
import type { PopupChildWindowOptions } from '../../guest-lifecycle/popups/presentation/browser-popup-window-contract'
import { allowPageUnload } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import { trackBrowserPopupUserAgentDemand } from '../../guest-lifecycle/manager/navigation/browser-guest-frame-user-agent-demand'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from '../../guest-lifecycle/popups/browser-guest-noopener-popup'
import { BrowserRouteGuestPopupTracker } from './browser-route-guest-popup-tracker'

export type { BrowserRouteGuestPopupController, BrowserRouteGuestPopupDependencies }
export type {
  BrowserRouteGuestPopupSnapshot,
  BrowserRouteGuestPopupStateEvent
} from './browser-route-guest-popup-tracker'

export const MAX_BROWSER_ROUTE_GUEST_POPUPS = 4

export function createBrowserRouteGuestPopupController(input: {
  opener: WebContents
  partition: string
  /** Blank popup documents still require live route authority. */
  isNavigationAllowed: (url: string) => boolean
  dependencies: BrowserRouteGuestPopupDependencies
}): BrowserRouteGuestPopupController {
  const openPopupWindow = input.dependencies.openPopupWindow ?? openPopupWithOriginBar
  const popups = new Set<BrowserRouteGuestPopupWindow>()
  let pendingDirect = 0
  const gestures = new Set<BrowserGuestInputGesture>()
  const popupWebContentsIds = new Set<number>()
  const { isAgentCommandShownHere } = input.dependencies
  const openerGesture = trackBrowserGuestInputGesture(input.opener, { isAgentCommandShownHere })
  gestures.add(openerGesture)
  // Only disposal is permanent; navigation authority may return after reconnect.
  let disposed = false
  const tracker = new BrowserRouteGuestPopupTracker(
    input.opener,
    () => disposed,
    input.dependencies.onPopupState,
    input.dependencies.closePopupTimeoutMs
  )

  const navigationAllowed = (url: string): boolean =>
    input.isNavigationAllowed(isBlankBrowserPopupUrl(url) ? ORCA_BROWSER_BLANK_URL : url)

  // Authority can be revoked while Chromium creates a child, so createWindow asks again.
  const routePermits = (url: string | null): url is string =>
    !disposed && url !== null && navigationAllowed(url)

  const onPopupNavigate = (event: Electron.Event, url: string): void => {
    if (disposed || !normalizeBrowserPopupUrl(url) || !navigationAllowed(url)) {
      event.preventDefault()
    }
  }

  const preparePopupContents = (contents: WebContents): boolean => {
    let contentsPartition: string | null = null
    let popupWebContentsId = 0
    try {
      contentsPartition = input.dependencies.getPartitionForSession(contents.session)
      popupWebContentsId = contents.id
    } catch {
      contentsPartition = null
    }
    if (
      disposed ||
      contentsPartition !== input.partition ||
      !navigationAllowed(ORCA_BROWSER_BLANK_URL)
    ) {
      return false
    }
    // Reject popups without the route WebRTC policy to prevent direct STUN/UDP egress.
    if (!enforceBrowserRouteWebRtcPolicy(contents, () => {})) {
      return false
    }
    const gesture = trackBrowserGuestInputGesture(contents, {
      isAgentCommandShownHere,
      onActivatingInput: (byAgent) => {
        if (byAgent && !input.dependencies.isPersonCommandRunning?.(contents.id)) {
          return
        }
        try {
          input.dependencies.releaseAgentLead?.(input.opener.id)
        } catch {
          // A destroyed opener has no lead left to release.
        }
      }
    })
    gestures.add(gesture)
    try {
      contents.setWindowOpenHandler(buildWindowOpenHandler(contents, gesture))
      contents.on('will-navigate', onPopupNavigate)
      contents.on('will-redirect', onPopupNavigate)
      // Popups skip attachGuestPolicies, so install its unload rule here.
      contents.on('will-prevent-unload', allowPageUnload)
      trackBrowserPopupUserAgentDemand(contents)
      // Register before first navigation so downloads can resolve the root page.
      registerPopupOwnership(popupWebContentsId)
      if (disposed || !navigationAllowed(ORCA_BROWSER_BLANK_URL)) {
        releasePopupOwnership(popupWebContentsId)
        gestures.delete(gesture)
        gesture.dispose()
        return false
      }
      contents.once('destroyed', () => {
        tracker.markClosed(popupWebContentsId)
        releasePopupOwnership(popupWebContentsId)
        gestures.delete(gesture)
        gesture.dispose()
      })
      tracker.watch(contents, popupWebContentsId)
    } catch {
      tracker.markClosed(popupWebContentsId)
      releasePopupOwnership(popupWebContentsId)
      gestures.delete(gesture)
      gesture.dispose()
      return false
    }
    return true
  }

  const registerPopupOwnership = (popupWebContentsId: number): void => {
    let openerWebContentsId = 0
    try {
      openerWebContentsId = input.opener.id
    } catch {
      return
    }
    popupWebContentsIds.add(popupWebContentsId)
    registerBrowserRouteGuestPopup({ popupWebContentsId, openerWebContentsId })
  }

  const reportPopup = (kind: 'blocked' | 'opened', rawUrl: unknown): void => {
    try {
      const payload = {
        openerWebContentsId: input.opener.id,
        url: typeof rawUrl === 'string' ? rawUrl : ''
      }
      if (kind === 'blocked') {
        input.dependencies.reportBlockedPopup?.(payload)
      } else {
        input.dependencies.reportOpenedPopup?.(payload)
      }
    } catch {}
  }
  const reportBlockedPopup = (rawUrl: unknown): void => reportPopup('blocked', rawUrl)
  const reportOpenedPopup = (rawUrl: unknown): void => reportPopup('opened', rawUrl)

  const releasePopupOwnership = (popupWebContentsId: number): void => {
    tracker.markClosed(popupWebContentsId)
    const owned = popupWebContentsIds.delete(popupWebContentsId)
    releaseBrowserRouteGuestPopup(popupWebContentsId)
    if (owned) {
      input.dependencies.popupReleased?.(input.opener)
    }
  }

  const openPopup = (options: PopupChildWindowOptions, targetUrl: string): WebContents => {
    const opened = Boolean(options.webContents || options.nativeWindow || options.loadInitialUrl)
    if (!opened) {
      reportBlockedPopup(targetUrl)
    }
    const popup = openPopupWindow(options, targetUrl, preparePopupContents)
    popups.add(popup)
    let popupWcId: number | null = null
    try {
      popupWcId = popup.contentWebContents.id
    } catch {}
    if (popupWcId !== null && tracker.attachWindow(popupWcId, popup) && opened) {
      reportOpenedPopup(targetUrl)
    }
    popup.onClosed(() => {
      popups.delete(popup)
      if (popupWcId !== null) {
        tracker.markClosed(popupWcId)
      }
    })
    if (disposed) {
      popup.close()
    }
    return popup.contentWebContents
  }

  function buildWindowOpenHandler(
    source: WebContents,
    gesture: BrowserGuestInputGesture
  ): (details?: PopupRequest) => Electron.WindowOpenHandlerResponse {
    return (details) => {
      const observed = gesture.consume()
      const normalized = normalizeBrowserPopupUrl(details?.url)
      const permitted = routePermits(normalized)
      const request: NewBrowserTabPopupRequest = {
        url: details?.url ?? normalized ?? '',
        frameName: details?.frameName ?? '',
        disposition: details?.disposition ?? '',
        postBody: details?.postBody,
        features: details?.features
      }
      const noOpener = resolveGuestNoOpenerPopup({
        source,
        gesture,
        ...request,
        features: details?.features,
        referrer: details?.referrer
      })
      const allowTab = !noOpener.preserveSandbox
      const openTab = (opener?: Electron.WebFrameMain | null) =>
        Boolean(input.dependencies.openNewTabPopup?.(source, request, observed, opener))
      if (permitted && allowTab && openTab(noOpener.isGuestNoOpener ? null : undefined)) {
        return { action: 'deny' }
      }
      // At the cap, a request waiting on its child's opener may still become a tab, so createWindow applies the cap.
      const capped =
        popups.size + pendingDirect >= MAX_BROWSER_ROUTE_GUEST_POPUPS &&
        (!waitsForPopupOpener(request, observed) || noOpener.isGuestNoOpener || !allowTab)
      if (!permitted || capped || !observed) {
        if (!disposed) {
          reportBlockedPopup(details?.url)
        }
        return { action: 'deny' }
      }
      const options = {
        ...ROUTE_POPUP_WINDOW_OPTIONS,
        // Inherit the opener's cookies and SOCKS route even without a Chromium opener relationship.
        webPreferences: { ...ROUTE_POPUP_WINDOW_OPTIONS.webPreferences, partition: input.partition }
      }
      const targetUrl = details?.url ?? normalized
      return buildManagedGuestChildPopupResponse({
        guest: source,
        ...details,
        url: targetUrl,
        noOpener,
        baseOptions: options,
        showWhenAppActive: observed.byAgent,
        hasOwner: () => !disposed && navigationAllowed(ORCA_BROWSER_BLANK_URL),
        onDirectStart: () => void (pendingDirect += 1),
        onDirectSettled: () => void (pendingDirect = Math.max(0, pendingDirect - 1)),
        openDirect: (o) =>
          void (
            !disposed &&
            routePermits(normalized) &&
            (popups.size >= MAX_BROWSER_ROUTE_GUEST_POPUPS
              ? reportBlockedPopup(targetUrl)
              : openPopup(o, targetUrl))
          ),
        tryOpenAsTabWithoutOpener: (childOpener) =>
          routePermits(normalized) && openTab(childOpener),
        createChildWindow: (o) => {
          if (popups.size >= MAX_BROWSER_ROUTE_GUEST_POPUPS) {
            reportBlockedPopup(request.url)
            return discardPopupChildWindow(o, request.url)
          }
          const loadInitialUrl =
            !o.webContents && allowTab && !details?.postBody && !isBlankBrowserPopupUrl(normalized)
          return openPopup(
            o.nativeWindow ? o : { ...o, showWhenAppActive: observed.byAgent, loadInitialUrl },
            targetUrl
          )
        }
      })
    }
  }

  const closeAll = (): void => {
    for (const popup of popups) {
      popups.delete(popup)
      try {
        popup.close()
      } catch {}
    }
  }

  return {
    windowOpenHandler: buildWindowOpenHandler(input.opener, openerGesture),
    listPopups: () => tracker.list(),
    hasPopup: (popupPageId) => tracker.has(popupPageId),
    closePopup: (popupPageId, signal) => tracker.close(popupPageId, signal),
    closeAll,
    dispose: () => {
      disposed = true
      closeAll()
      // Release ownership before asynchronous destruction so downloads cannot target a retired page.
      for (const popupWebContentsId of popupWebContentsIds) {
        releasePopupOwnership(popupWebContentsId)
      }
      for (const gesture of gestures) {
        gestures.delete(gesture)
        gesture.dispose()
      }
    }
  }
}
