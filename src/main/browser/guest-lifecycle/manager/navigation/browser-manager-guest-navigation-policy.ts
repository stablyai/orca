import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken,
  toSecureCertificateEndpoint
} from '../../../../../shared/browser/navigation/browser-url'
import {
  isChromiumInternalErrorUrl,
  isStartedByOwnPage,
  isStartedByTopDocument
} from './browser-main-frame-navigation'
import { readGuestNavigationState } from '../../navigation/browser-guest-navigation-state'
import { getLastDesktopUserInputStartedAt } from '../../input/browser-guest-input-gesture'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '../../../../../shared/browser/identity/browser-subframe-unload'
import {
  noteBrowserGuestSubframeNavigation,
  noteBrowserGuestSubframeUnloaded,
  settleBrowserGuestSubframe
} from './browser-guest-frame-user-agent-demand'
import { watchDecisionBlockedMainFrames } from '../../../sessions/requests/browser-session-request-decisions'
import { BrowserManagerGuestPopupPolicy } from '../popups/browser-manager-guest-popup-policy'
import { isLocalFileLinkFromLocalPage } from '../popups/browser-local-file-link-policy'
import { installBrowserGuestUnloadPolicy } from '../../navigation/browser-guest-unload-policy'
import {
  initiatingFrameUrl,
  noteBrowserStartedLoadCommitted
} from '../../prompts/browser-external-app-launch'
import { isSameExtensionNavigation } from '../../../../../shared/browser/extensions/browser-extension-url'
import {
  browserNavigationLeavesFaviconOrigin,
  pickDisplayableFaviconUrl,
  remoteTabFaviconUrl
} from '../../../../../shared/browser/browser-favicon-url'

import { WindowPageRows } from '../window-page-rows'

export abstract class BrowserManagerGuestNavigationPolicy extends BrowserManagerGuestPopupPolicy {
  readonly windowPageRows = new WindowPageRows()

  protected installGuestNavigationPolicy(guest: Electron.WebContents): () => void {
    let popupNeedsActivation = this.popupOwnerContextByGuestId.has(guest.id)
    let browserStartedLoad = false
    const navigationGuard = (
      event: Electron.Event<{ initiator?: Electron.WebFrameMain | null }>,
      url: string,
      isMainFrame: boolean
    ): boolean => {
      // Challenge resources use HTTP(S) blobs; opaque blobs remain blocked.
      if (url.startsWith('blob:https://') || url.startsWith('blob:http://')) {
        return true
      }
      // Initial file previews are allowed; web navigations and redirects must not reach local files.
      if (url.startsWith('file:')) {
        event.preventDefault()
        return false
      }
      // Why: an extension page (admitted at attach) may move between its own pages, nowhere else.
      if (url.startsWith('chrome-extension:') && isSameExtensionNavigation(guest.getURL(), url)) {
        return true
      }
      if (!normalizeBrowserNavigationUrl(url)) {
        // Initial-src validation does not cover later navigations.
        event.preventDefault()
        this.requestExternalAppLaunch(guest, url, () => initiatingFrameUrl(event.initiator), {
          // A request with no observable initiator cannot borrow the tab's site.
          pageInitiated: Boolean(event.initiator),
          // Only the top document navigating itself speaks for the tab's site (window.open and
          // frame requests cannot prove that), and an agent's navigation must not open apps unasked.
          unattended:
            isMainFrame &&
            isStartedByTopDocument(guest, event.initiator) &&
            !this.isAgentLeadingGuest(guest.id) &&
            (!popupNeedsActivation || getLastDesktopUserInputStartedAt(guest) !== null)
        })
        return false
      }
      return true
    }

    const willNavigateHandler = (event: Electron.Event, url: string): void => {
      // Electron emits this for renderer navigations even if the initiating frame is gone.
      browserStartedLoad = false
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
      this.updatePendingNavigationForRedirect(
        guest.id,
        url,
        isStartedByOwnPage(guest, event.initiator)
      )
      void this.retargetTabIdentity(guest, url)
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
      const failedNavigationWasCurrent = this.failPendingNavigation(guest.id, validatedURL)
      if (failedNavigationWasCurrent) {
        void this.retargetTabIdentity(guest, guest.getURL())
      }
      const browserPageId = this.tabIdByWebContentsId.get(guest.id)
      const certificateFailure = browserPageId
        ? this.certificateTrustController?.getFailure(browserPageId)
        : null
      if (
        certificateFailure &&
        toSecureCertificateEndpoint(validatedURL || guest.getURL()) ===
          toSecureCertificateEndpoint(certificateFailure.origin)
      ) {
        // Preserve the certificate warning instead of replacing it with ERR_ABORTED.
        return
      }
      if (errorCode === -3) {
        // An abort must restore the error hidden when navigation started.
        const clearedError = this.clearedLoadErrorsByGuestId.get(guest.id)
        if (clearedError !== undefined) {
          this.clearedLoadErrorsByGuestId.delete(guest.id)
          this.loadErrorsByGuestId.set(guest.id, clearedError)
          this.forwardOrQueueGuestLoadFailure(guest.id, clearedError)
          this.notifyBrowserGuestStateChanged(guest.id)
        }
        return
      }
      this.clearedLoadErrorsByGuestId.delete(guest.id)
      const loadError = this.buildLoadError(
        errorCode,
        errorDescription || 'This site could not be reached.',
        validatedURL || guest.getURL() || 'about:blank'
      )
      this.loadErrorsByGuestId.set(guest.id, loadError)
      this.forwardOrQueueGuestLoadFailure(guest.id, loadError)
      this.notifyBrowserGuestStateChanged(guest.id)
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
      if (!isInPlace && browserNavigationLeavesFaviconOrigin(guest.getURL(), url)) {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      // getURL() still names the committed document; UA writers need the in-flight target.
      this.startPendingNavigation(guest.id, url, isStartedByOwnPage(guest, event.initiator))
      void this.presentTabIdentityAtNavigationStart(guest, url, isInPlace)
      this.certificateTrustController?.onMainFrameNavigationStarted(guest.id)
      // Replacement navigation must not replay a previous pre-registration failure.
      this.pendingLoadFailuresByGuestId.delete(guest.id)
      const activeError = this.loadErrorsByGuestId.get(guest.id)
      if (activeError === undefined) {
        // Discard stale errors so a later abort cannot resurrect them.
        this.clearedLoadErrorsByGuestId.delete(guest.id)
        return
      }
      this.clearedLoadErrorsByGuestId.set(guest.id, activeError)
      this.loadErrorsByGuestId.delete(guest.id)
      this.notifyBrowserGuestStateChanged(guest.id)
    }

    // pushState with an unchanged address still adds a history entry the Back button must see.
    let publishedHistory = ''
    const readHistory = (): string => {
      const history = readGuestNavigationState(guest)
      return `${history.canGoBack}|${history.canGoForward}`
    }

    const didNavigateHandler = (_event: Electron.Event, url: string): void => {
      // Why not page-started loads: a page reloading itself must not earn another unasked launch.
      if (browserStartedLoad) {
        browserStartedLoad = false
        popupNeedsActivation = false
        noteBrowserStartedLoadCommitted(guest)
      }
      // A redirect can still land on another origin.
      if (browserNavigationLeavesFaviconOrigin(publishedUrl, url)) {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      publishedUrl = redactKagiSessionToken(guest.getURL())
      publishedHistory = readHistory()
      this.pendingNavigationByGuestId.delete(guest.id)
      this.settleUserAgentDemand(guest)
      // Committing makes the hidden error obsolete; a later abort must not restore it.
      this.clearedLoadErrorsByGuestId.delete(guest.id)
      this.siteDisplayController?.onMainFrameNavigationCommitted(guest.id)
      // Offscreen pages have no renderer to publish their committed URL.
      this.notifyBrowserGuestStateChanged(guest.id)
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
        this.notifyBrowserGuestStateChanged(guest.id)
      }
    }

    // A listed page's icon arriving publishes; later swaps (animated or status icons) ride the page's
    // next publish instead of one per frame.
    const faviconUpdatedHandler = (_event: Electron.Event, favicons: string[]): void => {
      if (!this.isListedAsServerPage(guest.id) && !this.windowPageRows.observed) {
        return
      }
      const next = remoteTabFaviconUrl(pickDisplayableFaviconUrl(favicons))
      const hadIcon = this.remoteTabFaviconUrlByGuestId.has(guest.id)
      if (next) {
        this.remoteTabFaviconUrlByGuestId.set(guest.id, next)
      } else {
        this.remoteTabFaviconUrlByGuestId.delete(guest.id)
      }
      if (next && !hadIcon) {
        this.notifyBrowserGuestStateChanged(guest.id)
      }
    }

    // Offscreen pages have no renderer; titles parse after commit and loads finish later.
    const offscreenStateChangedHandler = (): void => {
      if (this.isListedAsServerPage(guest.id) || this.windowPageRows.observed) {
        this.offscreenGuestStateNotices.schedule(String(guest.id))
      }
    }

    guest.on('will-navigate', willNavigateHandler)
    guest.on('will-redirect', willRedirectHandler)
    guest.on('did-start-navigation', didStartNavigationHandler)
    guest.on('did-navigate', didNavigateHandler)
    guest.on('did-navigate-in-page', didNavigateInPageHandler)
    guest.on('page-favicon-updated', faviconUpdatedHandler)
    guest.on('page-title-updated', offscreenStateChangedHandler)
    guest.on('did-start-loading', offscreenStateChangedHandler)
    guest.on('did-stop-loading', offscreenStateChangedHandler)
    // Subframe commits and failures (an error page is a failure, not a commit) settle that frame.
    const subframeSettled = (...args: unknown[]): void => {
      const [isMainFrame, processId, routingId] = args.slice(-3)
      if (isMainFrame === false && typeof processId === 'number' && typeof routingId === 'number') {
        settleBrowserGuestSubframe(guest, processId, routingId)
      }
    }
    guest.on('did-frame-navigate', subframeSettled)
    guest.on('did-fail-provisional-load', subframeSettled)
    const subframeUnloaded = (event: Electron.IpcMainEvent, channel: string): void => {
      if (channel === BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL && event.sender === guest) {
        noteBrowserGuestSubframeUnloaded(guest, event.senderFrame)
      }
    }
    guest.on('ipc-message', subframeUnloaded)
    guest.on('did-fail-load', didFailLoadHandler)
    // Why emit: an extension-blocked guest main frame commits no error page, so Electron reports
    // nothing; every did-fail-load reader (this policy, the pane, webNavigation) needs the failure.
    const stopWatchingBlockedMainFrames = watchDecisionBlockedMainFrames(guest.id, (url) => {
      const { processId, routingId } = guest.mainFrame
      guest.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT', url, true, processId, routingId)
    })
    const disposeUnloadPolicy = installBrowserGuestUnloadPolicy(guest)
    const handleDestroyed = (): void => {
      const browserTabId = this.tabIdByWebContentsId.get(guest.id)
      // Primary guests also own per-page callbacks that capture their WebContents.
      if (browserTabId && this.webContentsIdByTabId.get(browserTabId) === guest.id) {
        this.unregisterGuest(browserTabId, 'guest-destroyed')
        return
      }
      this.cleanupGuestPolicyAttachment(guest.id)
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
        guest.off('will-navigate', willNavigateHandler)
        guest.off('will-redirect', willRedirectHandler)
        guest.off('did-start-navigation', didStartNavigationHandler)
        guest.off('did-navigate', didNavigateHandler)
        guest.off('did-navigate-in-page', didNavigateInPageHandler)
        guest.off('page-favicon-updated', faviconUpdatedHandler)
        guest.off('page-title-updated', offscreenStateChangedHandler)
        guest.off('did-start-loading', offscreenStateChangedHandler)
        guest.off('did-stop-loading', offscreenStateChangedHandler)
        guest.off('did-frame-navigate', subframeSettled)
        guest.off('did-fail-provisional-load', subframeSettled)
        guest.off('ipc-message', subframeUnloaded)
        guest.off('did-fail-load', didFailLoadHandler)
        disposeUnloadPolicy()
      }
    }
  }
}
