import {
  redactKagiSessionToken,
  toSecureCertificateEndpoint
} from '#shared/browser/navigation/browser-url'
import { isChromiumInternalErrorUrl, isStartedByOwnPage } from './browser-main-frame-navigation'
import { readGuestNavigationState } from '../../navigation/browser-guest-navigation-state'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '#shared/browser/identity/browser-subframe-unload'
import {
  noteBrowserGuestSubframeNavigation,
  noteBrowserGuestSubframeUnloaded,
  settleBrowserGuestSubframe
} from './browser-guest-frame-user-agent-demand'
import { watchDecisionBlockedMainFrames } from '../../../sessions/requests/browser-session-request-decisions'
import { isLocalFileLinkFromLocalPage } from '../popups/browser-local-file-link-policy'
import { installBrowserGuestUnloadPolicy } from '../../navigation/browser-guest-unload-policy'
import { noteBrowserStartedLoadCommitted } from '../../prompts/browser-external-app-launch'
import { browserNavigationLeavesFaviconOrigin } from '#shared/browser/browser-favicon-url'
import type { BrowserCertificateTrustController } from '../../../certificate-trust/browser-certificate-trust-controller'
import type { BrowserSiteDisplayController } from '../../../site-settings/display/browser-site-display-controller'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageControl } from '../control/browser-page-control'
import type { BrowserGuestPopups } from '../popups/browser-guest-popups'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserGuestStateNotices } from '../rows/browser-guest-state-notices'
import type { BrowserPageRowState } from '../rows/browser-page-row-state'
import type { BrowserGuestLoadErrors } from './browser-guest-load-errors'
import { keepBrowserDocument } from '../../browser-guest-document'
import { createBrowserNavigationGuard } from './browser-navigation-guard'
import type { BrowserPendingNavigations } from './browser-pending-navigations'
import type { BrowserTabUserAgents } from './browser-tab-user-agents'

type BrowserGuestNavigationPolicyDeps = {
  guests: Pick<BrowserGuestLookup, 'guestIdByPageId' | 'pageIdByGuestId' | 'popupOwnerByGuestId'>
  navigations: Pick<
    BrowserPendingNavigations,
    'start' | 'noteChosenByPage' | 'redirect' | 'fail' | 'forget'
  >
  userAgents: Pick<BrowserTabUserAgents, 'presentAtNavigationStart' | 'retarget' | 'settleDemand'>
  loadErrors: Pick<BrowserGuestLoadErrors, 'report' | 'hide' | 'restoreHidden' | 'dropHidden'>
  rowState: Pick<
    BrowserPageRowState,
    'recordHttpStatus' | 'forgetHttpStatus' | 'noteFavicons' | 'hasFavicon' | 'clearFavicon'
  >
  notices: Pick<BrowserGuestStateNotices, 'guestChanged' | 'guestChangedSoon' | 'isRowRead'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'dropPendingLoadFailure'>
  control: Pick<BrowserPageControl, 'isAgentLeadingGuest'>
  popups: Pick<BrowserGuestPopups, 'requestExternalAppLaunch'>
  certificateTrust: () => Pick<
    BrowserCertificateTrustController,
    'getFailure' | 'onMainFrameNavigationStarted'
  > | null
  siteDisplay: () => Pick<BrowserSiteDisplayController, 'onMainFrameNavigationCommitted'> | null
  unregisterPage: (browserPageId: string, reason: 'guest-destroyed') => void
  /** Retires a destroyed guest no page shows, such as a popup. */
  retireGuest: (guestId: number) => void
}

/** Decides where a guest may navigate, and records each main-frame load as it starts, commits or fails. */
export class BrowserGuestNavigationPolicy {
  constructor(private readonly deps: BrowserGuestNavigationPolicyDeps) {}

  install(guest: Electron.WebContents): () => void {
    let popupNeedsActivation = this.deps.guests.popupOwnerByGuestId.has(guest.id)
    let browserStartedLoad = false
    const navigationGuard = createBrowserNavigationGuard(guest, {
      isAgentLeadingGuest: (guestId) => this.deps.control.isAgentLeadingGuest(guestId),
      requestExternalAppLaunch: (...args) => this.deps.popups.requestExternalAppLaunch(...args),
      popupNeedsActivation: () => popupNeedsActivation
    })

    const willNavigateHandler = (event: Electron.Event, url: string): void => {
      // Electron emits this for renderer navigations even if the initiating frame is gone.
      browserStartedLoad = false
      this.deps.navigations.noteChosenByPage(guest.id)
      if (isLocalFileLinkFromLocalPage(guest, url)) {
        return
      }
      // will-navigate reports main-frame navigations only.
      navigationGuard(event, url, true)
    }

    const willRedirectHandler = (
      event: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
      url: string,
      _isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (!navigationGuard(event, url, isMainFrame) || isChromiumInternalErrorUrl(url)) {
        return
      }
      if (!isMainFrame) {
        noteBrowserGuestSubframeNavigation(guest, url, event.frame)
        return
      }
      this.deps.navigations.redirect(guest.id, url, isStartedByOwnPage(guest, event.initiator))
      void this.deps.userAgents.retarget(guest, url)
    }

    const didFailLoadHandler = (
      _event: Electron.Event,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame) {
        return
      }
      // A failed navigation must not leave its target as the current host.
      const failedNavigationWasCurrent = this.deps.navigations.fail(guest.id, validatedURL)
      if (failedNavigationWasCurrent) {
        keepBrowserDocument(guest)
        void this.deps.userAgents.retarget(guest, guest.getURL())
      }
      const browserPageId = this.deps.guests.pageIdByGuestId.get(guest.id)
      const certificateFailure = browserPageId
        ? this.deps.certificateTrust()?.getFailure(browserPageId)
        : null
      if (
        certificateFailure &&
        toSecureCertificateEndpoint(validatedURL || guest.getURL()) ===
          toSecureCertificateEndpoint(certificateFailure.origin)
      ) {
        // Preserve the certificate warning instead of replacing it with ERR_ABORTED.
        this.deps.rowState.forgetHttpStatus(guest.id)
        return
      }
      if (errorCode === -3) {
        return
      }
      this.deps.rowState.forgetHttpStatus(guest.id)
      this.deps.loadErrors.dropHidden(guest.id)
      this.deps.loadErrors.report(
        guest.id,
        errorCode,
        errorDescription || 'This site could not be reached.',
        validatedURL || guest.getURL() || 'about:blank'
      )
      this.deps.notices.guestChanged(guest.id)
    }

    let publishedUrl: string | null = null
    const didStartNavigationHandler = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      url: string,
      isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame) {
        noteBrowserGuestSubframeNavigation(guest, url, event.frame)
        return
      }
      if (!isInPlace) {
        // A popup's initial navigation can lack an initiator even when the opener requested it.
        browserStartedLoad = !event.initiator && (publishedUrl !== null || !popupNeedsActivation)
      }
      if (isChromiumInternalErrorUrl(url)) {
        return
      }
      // Like the tab strip: a load that fails on the new origin never commits to clear it.
      if (
        !isInPlace &&
        this.deps.rowState.hasFavicon(guest.id) &&
        browserNavigationLeavesFaviconOrigin(guest.getURL(), url)
      ) {
        this.deps.rowState.clearFavicon(guest.id)
      }
      // getURL() still names the committed document; UA writers need the in-flight target.
      this.deps.navigations.start(
        guest.id,
        url,
        isStartedByOwnPage(guest, event.initiator),
        isInPlace ? 'same-document' : event.initiator ? 'with-initiator' : 'without-initiator'
      )
      void this.deps.userAgents.presentAtNavigationStart(guest, url, isInPlace)
      this.deps.certificateTrust()?.onMainFrameNavigationStarted(guest.id)
      // Replacement navigation must not replay a previous pre-registration failure.
      this.deps.guestEvents.dropPendingLoadFailure(guest.id)
      if (this.deps.loadErrors.hide(guest.id)) {
        this.deps.notices.guestChanged(guest.id)
      }
    }

    // pushState with an unchanged address still adds a history entry the Back button must see.
    let publishedHistory = ''
    const readHistory = (): string => {
      const history = readGuestNavigationState(guest)
      return `${history.canGoBack}|${history.canGoForward}`
    }

    const didNavigateHandler = (
      _event: Electron.Event,
      url: string,
      httpResponseCode?: number
    ): void => {
      // Why not page-started loads: a page reloading itself must not earn another unasked launch.
      if (browserStartedLoad) {
        browserStartedLoad = false
        popupNeedsActivation = false
        noteBrowserStartedLoadCommitted(guest)
      }
      // A redirect can still land on another origin.
      if (
        this.deps.rowState.hasFavicon(guest.id) &&
        browserNavigationLeavesFaviconOrigin(publishedUrl, url)
      ) {
        this.deps.rowState.clearFavicon(guest.id)
      }
      publishedUrl = redactKagiSessionToken(guest.getURL())
      publishedHistory = readHistory()
      this.deps.navigations.forget(guest.id)
      this.deps.userAgents.settleDemand(guest)
      // Committing makes the hidden error obsolete; a later abort must not restore it.
      this.deps.loadErrors.dropHidden(guest.id)
      this.deps.rowState.recordHttpStatus(guest, url, httpResponseCode)
      this.deps.siteDisplay()?.onMainFrameNavigationCommitted(guest.id)
      // Offscreen pages have no renderer to publish their committed URL.
      this.deps.notices.guestChanged(guest.id)
    }

    const didNavigateInPageHandler = (
      _event: Electron.Event,
      _url: string,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame) {
        return
      }
      const address = redactKagiSessionToken(guest.getURL())
      const history = readHistory()
      // replaceState reports here even when the address stays the same.
      if (address !== publishedUrl || history !== publishedHistory) {
        publishedUrl = address
        publishedHistory = history
        this.deps.notices.guestChanged(guest.id)
      }
    }

    // A listed page's icon arriving publishes; later swaps (animated or status icons) ride the page's
    // next publish instead of one per frame.
    const faviconUpdatedHandler = (_event: Electron.Event, favicons: string[]): void => {
      const pageId = this.deps.guests.pageIdByGuestId.get(guest.id)
      const arrived = this.deps.rowState.noteFavicons(guest, pageId, favicons)
      if (arrived && this.deps.notices.isRowRead(guest.id)) {
        this.deps.notices.guestChanged(guest.id)
      }
    }

    // Offscreen pages have no renderer; titles parse after commit and loads finish later.
    const offscreenStateChangedHandler = (): void => {
      if (this.deps.notices.isRowRead(guest.id)) {
        this.deps.notices.guestChangedSoon(guest.id)
      }
    }

    // Stop, a download and an answer without a page (204) end a load that never commits or fails.
    const didStopLoadingHandler = (): void => {
      if (this.deps.loadErrors.restoreHidden(guest.id)) {
        this.deps.notices.guestChanged(guest.id)
      }
      offscreenStateChangedHandler()
    }

    // Subframe commits and failures (an error page is a failure, not a commit) settle that frame.
    const subframeSettled = (...args: unknown[]): void => {
      const [isMainFrame, processId, routingId] = args.slice(-3)
      if (isMainFrame === false && typeof processId === 'number' && typeof routingId === 'number') {
        settleBrowserGuestSubframe(guest, processId, routingId)
      }
    }
    const subframeUnloaded = (event: Electron.IpcMainEvent, channel: string): void => {
      if (channel === BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL && event.sender === guest) {
        noteBrowserGuestSubframeUnloaded(guest, event.senderFrame)
      }
    }
    const unbindListeners: (() => void)[] = []
    const bind: Electron.WebContents['on'] = (eventName: never, handler: never) => {
      guest.on(eventName, handler)
      unbindListeners.push(() => guest.off(eventName, handler))
      return guest
    }
    bind('will-navigate', willNavigateHandler)
    bind('will-redirect', willRedirectHandler)
    bind('did-start-navigation', didStartNavigationHandler)
    bind('did-navigate', didNavigateHandler)
    bind('did-navigate-in-page', didNavigateInPageHandler)
    bind('page-favicon-updated', faviconUpdatedHandler)
    bind('page-title-updated', offscreenStateChangedHandler)
    bind('did-start-loading', offscreenStateChangedHandler)
    bind('did-stop-loading', didStopLoadingHandler)
    bind('did-frame-navigate', subframeSettled)
    bind('did-fail-provisional-load', subframeSettled)
    bind('ipc-message', subframeUnloaded)
    bind('did-fail-load', didFailLoadHandler)
    // Why emit: an extension-blocked guest main frame commits no error page, so Electron reports
    // nothing; every did-fail-load reader (this policy, the pane, webNavigation) needs the failure.
    const stopWatchingBlockedMainFrames = watchDecisionBlockedMainFrames(guest.id, (url) => {
      const { processId, routingId } = guest.mainFrame
      guest.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT', url, true, processId, routingId)
    })
    const disposeUnloadPolicy = installBrowserGuestUnloadPolicy(guest)
    const handleDestroyed = (): void => {
      const browserTabId = this.deps.guests.pageIdByGuestId.get(guest.id)
      // Primary guests also own per-page callbacks that capture their WebContents.
      if (browserTabId && this.deps.guests.guestIdByPageId.get(browserTabId) === guest.id) {
        this.deps.unregisterPage(browserTabId, 'guest-destroyed')
        return
      }
      this.deps.retireGuest(guest.id)
    }
    guest.on('destroyed', handleDestroyed)

    return () => {
      stopWatchingBlockedMainFrames()
      try {
        guest.off('destroyed', handleDestroyed)
      } catch {
        // guest may already be destroyed
      }
      if (!guest.isDestroyed()) {
        for (const unbind of unbindListeners) {
          unbind()
        }
        disposeUnloadPolicy()
      }
    }
  }
}
