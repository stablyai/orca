import type { Session, WebContents } from 'electron'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import {
  isBlankBrowserPopupUrl,
  normalizeBrowserPopupUrl,
  waitsForPopupOpener,
  type NewBrowserTabPopupRequest
} from '../../guest-lifecycle/popups/browser-popup-new-tab-intent'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import { trackBrowserGuestInputGesture } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import type {
  BrowserGuestInputGesture,
  ObservedBrowserGuestGesture
} from '../../guest-lifecycle/input/browser-guest-input-gesture'
import {
  registerBrowserRouteGuestPopup,
  releaseBrowserRouteGuestPopup
} from './browser-route-guest-popup-ownership'
import { ROUTE_POPUP_WINDOW_OPTIONS } from './browser-route-guest-popup-window-options'
import type { BrowserRouteGuestPopupWindow } from './browser-route-guest-popup-window-options'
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

export const MAX_BROWSER_ROUTE_GUEST_POPUPS = 4

export type BrowserRouteGuestPopupDependencies = {
  getPartitionForSession: (session: Session) => string | null
  /** Route guests replace the manager's popup handler, so a denial is otherwise entirely silent. */
  reportBlockedPopup?: (input: { openerWebContentsId: number; url: string }) => void
  popupReleased?: (opener: WebContents) => void
  /** The manager's new-tab policy; true when it answered the request. */
  openNewTabPopup?: (
    source: WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null,
    desktopUserActivation?: boolean
  ) => boolean
  /** A person's own input in a popup takes its opener's page back from the agent. */
  releaseAgentLead?: (openerWebContentsId: number) => void
  isAgentCommandShownHere?: (webContentsId: number) => boolean
  /** Injected input reaching this popup now is a paired viewer's, not an agent's. */
  isPersonCommandRunning?: (webContentsId: number) => boolean
  openPopupWindow?: (
    options: PopupChildWindowOptions,
    targetUrl: string,
    prepareContent: (contents: WebContents) => boolean
  ) => BrowserRouteGuestPopupWindow
}

export type BrowserRouteGuestPopupController = {
  windowOpenHandler: (details?: PopupRequest) => Electron.WindowOpenHandlerResponse
  closeAll: () => void
  dispose: () => void
}

type PopupRequest = {
  url?: string
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  disposition?: string
  features?: string
  frameName?: string
}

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
        releasePopupOwnership(popupWebContentsId)
        gestures.delete(gesture)
        gesture.dispose()
      })
    } catch {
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

  const reportBlockedPopup = (rawUrl: unknown): void => {
    try {
      input.dependencies.reportBlockedPopup?.({
        openerWebContentsId: input.opener.id,
        url: typeof rawUrl === 'string' ? rawUrl : ''
      })
    } catch {
      // Notification failure must not expose an exception to the page.
    }
  }

  const releasePopupOwnership = (popupWebContentsId: number): void => {
    const owned = popupWebContentsIds.delete(popupWebContentsId)
    releaseBrowserRouteGuestPopup(popupWebContentsId)
    if (owned) {
      input.dependencies.popupReleased?.(input.opener)
    }
  }

  const openPopup = (options: PopupChildWindowOptions, targetUrl: string): WebContents => {
    if (!options.webContents && !options.nativeWindow && !options.loadInitialUrl) {
      reportBlockedPopup(targetUrl)
    }
    const popup = openPopupWindow(options, targetUrl, preparePopupContents)
    popups.add(popup)
    popup.onClosed(() => popups.delete(popup))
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
      const { observed, desktopUserActivation } = gesture.consumeWindowOpen()
      const normalized = normalizeBrowserPopupUrl(details?.url)
      const permitted = routePermits(normalized)
      const request: NewBrowserTabPopupRequest = {
        url: details?.url ?? normalized ?? '',
        frameName: details?.frameName ?? '',
        disposition: details?.disposition ?? '',
        postBody: details?.postBody
      }
      const noOpener = resolveGuestNoOpenerPopup({
        source,
        gesture,
        ...request,
        features: details?.features
      })
      const allowTab = !noOpener.preserveSandbox
      const openTab = (opener?: Electron.WebFrameMain | null) =>
        Boolean(
          input.dependencies.openNewTabPopup?.(
            source,
            request,
            observed,
            opener,
            desktopUserActivation
          )
        )
      if (permitted && allowTab && openTab(noOpener.isGuestNoOpener ? null : undefined)) {
        return { action: 'deny' }
      }
      // At the cap, a request waiting on its child's opener may still become a tab, so createWindow applies the cap.
      const capped =
        popups.size + pendingDirect >= MAX_BROWSER_ROUTE_GUEST_POPUPS &&
        (!waitsForPopupOpener(request, observed, desktopUserActivation) ||
          noOpener.isGuestNoOpener ||
          !allowTab)
      const activated = Boolean(observed) || desktopUserActivation
      const showWhenAppActive = observed?.byAgent !== false
      if (!permitted || capped || !activated) {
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
        showWhenAppActive,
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
        nativeOpensAsTab: false,
        tryOpenAsTabWithoutOpener: (childOpener) =>
          routePermits(normalized) && openTab(childOpener),
        createChildWindow: (o) => {
          if (!o.nativeWindow && popups.size >= MAX_BROWSER_ROUTE_GUEST_POPUPS) {
            reportBlockedPopup(request.url)
            return discardPopupChildWindow(o, request.url)
          }
          const loadInitialUrl =
            !o.webContents && allowTab && !details?.postBody && !isBlankBrowserPopupUrl(normalized)
          return openPopup(
            o.nativeWindow ? o : { ...o, showWhenAppActive, loadInitialUrl },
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
