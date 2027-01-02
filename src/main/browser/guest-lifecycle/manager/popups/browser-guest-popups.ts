import { BaseWindow } from 'electron'
import { normalizeExternalBrowserUrl } from '#shared/browser/navigation/browser-url'
import {
  trackBrowserGuestInputGesture,
  type ObservedBrowserGuestGesture
} from '../../input/browser-guest-input-gesture'
import {
  isSystemBrowserChordPopupRequest,
  normalizeBrowserPopupUrl,
  shouldAnswerPopupAsBrowserTab,
  type NewBrowserTabPopupRequest
} from '../../popups/browser-popup-new-tab-intent'
import { openPopupInSystemBrowser } from '../../popups/browser-popup-system-browser'
import { safeOrigin } from '../../browser-event-origin'
import { isRejectedNativeBrowserPopup } from '../../popups/presentation/browser-popup-native-window'
import {
  createPageInitiatedTabBudget,
  type PageInitiatedTabBudget
} from '../../popups/browser-page-initiated-tab-budget'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageControl } from '../control/browser-page-control'
import type { BrowserDownloadClaims } from '../downloads/browser-download-claims'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserLinkTabs } from './browser-link-tabs'
import type { BrowserPopupWindows } from './browser-popup-windows'
import { isBrowserRouteGuestPopup } from '../../../routing/guest-authority/browser-route-guest-popup-ownership'
import { requestBrowserExternalAppLaunch } from '../../prompts/browser-external-app-launch'
import {
  isLocalFileLinkFromLocalPage,
  openLocalFileLinkAfterCheck
} from './browser-local-file-link-policy'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from '../../popups/browser-guest-noopener-popup'

type BrowserGuestPopupsDeps = {
  guests: Pick<BrowserGuestLookup, 'popupOwner' | 'resolvePagePromptTarget'>
  popupWindows: Pick<
    BrowserPopupWindows,
    'attachPopupGuestPolicies' | 'createPopupChildWindowWithOriginBar'
  >
  linkTabs: Pick<
    BrowserLinkTabs,
    'allowsNamedTabPopup' | 'isPopupShownToViewers' | 'openLinkInOrcaTab'
  >
  control: Pick<
    BrowserPageControl,
    | 'creditPageInput'
    | 'releaseAgentLead'
    | 'inheritAgentLead'
    | 'isAgentLedGuest'
    | 'isAgentLeadingGuest'
    | 'isAgentCommandShownHere'
  >
  downloadClaims: Pick<BrowserDownloadClaims, 'isAwaitingFrom'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'reportPopup'>
}

/** Answers what a guest's page opens: an Orca tab, a child window, the system browser or a refusal. */
export class BrowserGuestPopups {
  // A popup chain shares its root opener quota.
  private readonly tabBudgetByRootGuestId = new Map<number, PageInitiatedTabBudget>()

  constructor(private readonly deps: BrowserGuestPopupsDeps) {}

  forgetGuest(guestId: number): void {
    this.tabBudgetByRootGuestId.delete(guestId)
  }

  clear(): void {
    this.tabBudgetByRootGuestId.clear()
  }

  install(guest: Electron.WebContents): () => void {
    const gesture = trackBrowserGuestInputGesture(guest, {
      isAgentCommandShownHere: (guestId) => this.deps.control.isAgentCommandShownHere(guestId),
      onActivatingInput: (byAgent) => {
        this.deps.control.creditPageInput(guest.id)
        if (!byAgent) {
          this.deps.control.releaseAgentLead(guest.id)
        }
      }
    })
    const handleDidCreateWindow = (window: Electron.BrowserWindow): void => {
      // Popups inherit ownership without replacing the primary guest registration.
      if (isRejectedNativeBrowserPopup(window) || isBrowserRouteGuestPopup(window.webContents.id)) {
        return
      }
      this.deps.popupWindows.attachPopupGuestPolicies(
        window.webContents,
        this.deps.guests.popupOwner(guest.id)
      )
      this.deps.control.inheritAgentLead(guest.id, window.webContents.id)
    }
    guest.on('did-create-window', handleDidCreateWindow)
    guest.setWindowOpenHandler(({ url, frameName, disposition, postBody, features, referrer }) => {
      // Spend activation even on popups so it cannot fund a later tab.
      const popupGesture = gesture.consumeForPopup()
      const observed = popupGesture && !popupGesture.late ? popupGesture : null
      const request: NewBrowserTabPopupRequest = { url, frameName, disposition, postBody, features }
      const noOpener = resolveGuestNoOpenerPopup({ source: guest, gesture, ...request, referrer })
      request.referrer = noOpener.httpReferrer
      const externalUrl = normalizeExternalBrowserUrl(url)
      const browserTabId = this.deps.guests.popupOwner(guest.id)?.browserTabId ?? null
      const shownToViewers = this.deps.linkTabs.isPopupShownToViewers(guest.id, browserTabId)
      const openExternal = (targetUrl: string): void =>
        openPopupInSystemBrowser(targetUrl, (origin) =>
          this.deps.guestEvents.reportPopup(guest.id, { origin, action: 'opened-external' })
        )
      if (externalUrl && !shownToViewers && isSystemBrowserChordPopupRequest(request, observed)) {
        openExternal(externalUrl)
        return { action: 'deny' }
      }
      const allowTab = !noOpener.preserveSandbox
      const tabOpener = noOpener.isGuestNoOpener ? null : undefined
      if (
        allowTab &&
        this.openNewTabPopup(guest, request, observed, tabOpener, {
          allowViewerPopup: shownToViewers
        })
      ) {
        return { action: 'deny' }
      }
      // Hidden, not offscreen: Electron never sizes or paints an offscreen window.open child (electron/electron#55565).
      // Native popups must not target local files.
      if (browserTabId && normalizeBrowserPopupUrl(url) !== null) {
        const allowImmediatePopupFocus =
          observed?.byAgent === false ||
          (popupGesture?.byAgent === false &&
            !this.deps.control.isAgentLedGuest(guest.id) &&
            BaseWindow.getFocusedWindow() !== null)
        return buildManagedGuestChildPopupResponse({
          guest,
          url,
          frameName,
          disposition,
          features,
          referrer,
          noOpener,
          shownToViewers,
          // Only the desktop user's own click may bring a popup forward; agents and unfocused late opens wait.
          showWhenAppActive: !allowImmediatePopupFocus,
          hasOwner: () => Boolean(this.deps.guests.popupOwner(guest.id)),
          tryOpenAsTabWithoutOpener: (childOpener) =>
            this.openNewTabPopup(guest, request, observed, childOpener),
          createChildWindow: (options) =>
            this.deps.popupWindows.createPopupChildWindowWithOriginBar(
              guest,
              url,
              options,
              shownToViewers
            )
        })
      } else if (
        allowTab &&
        externalUrl &&
        !postBody &&
        !shownToViewers &&
        observed?.byAgent === false
      ) {
        openExternal(externalUrl)
      } else if (!this.requestExternalAppLaunch(guest, url, () => referrer.url || null)) {
        // Report only the origin: popup URLs can contain one-time tokens.
        this.deps.guestEvents.reportPopup(guest.id, { origin: safeOrigin(url), action: 'blocked' })
      }
      return { action: 'deny' }
    })

    return () => {
      gesture.dispose()
      try {
        guest.off('did-create-window', handleDidCreateWindow)
      } catch {
        // guest may already be destroyed
      }
    }
  }

  /**
   * Answers a new-tab request as an Orca tab; false leaves opener-dependent requests to a child window.
   * Once Chromium has created the child, pass its `childOpener`: only a child without one becomes a tab.
   */
  openNewTabPopup(
    guest: Electron.WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null,
    options?: { allowViewerPopup?: boolean }
  ): boolean {
    const ownerContext = this.deps.guests.popupOwner(guest.id)
    if (!ownerContext) {
      return false
    }
    const newTabUrl =
      normalizeExternalBrowserUrl(request.url) ??
      (isLocalFileLinkFromLocalPage(guest, request.url) ? request.url : null)
    const answersAsTab = shouldAnswerPopupAsBrowserTab(request, observed, childOpener, {
      ...options,
      allowNamedOpenerlessTab:
        childOpener === null &&
        this.deps.linkTabs.allowsNamedTabPopup(guest.id, ownerContext.browserTabId)
    })
    if (!newTabUrl || !answersAsTab) {
      return false
    }
    const report = (url: string, action: 'blocked' | 'opened-in-orca'): void =>
      this.deps.guestEvents.reportPopup(guest.id, { origin: safeOrigin(url), action })
    // Scripted opens persist as tabs, so opens without observed input consume a budget.
    if (!observed && !this.tryConsumePageInitiatedTab(ownerContext.rootGuestWebContentsId)) {
      report(newTabUrl, 'blocked')
      return true
    }
    const agentOpened =
      observed?.byAgent !== false && this.deps.control.isAgentLeadingGuest(guest.id)
    const open = (url: string): void => {
      // A new tab's download would miss the agent's `download` claim, so save the link here.
      if (this.deps.downloadClaims.isAwaitingFrom(guest.id, ownerContext.rootGuestWebContentsId)) {
        guest.downloadURL(url)
      } else if (
        this.deps.linkTabs.openLinkInOrcaTab(
          ownerContext.browserTabId,
          url,
          request.disposition !== 'background-tab',
          agentOpened,
          request.referrer
        )
      ) {
        report(url, 'opened-in-orca')
      }
    }
    if (/^file:/i.test(newTabUrl)) {
      void openLocalFileLinkAfterCheck(guest, newTabUrl, {
        open,
        reportBlocked: () => report(newTabUrl, 'blocked'),
        isOwnerCurrent: () =>
          this.deps.guests.popupOwner(guest.id)?.browserTabId === ownerContext.browserTabId
      })
    } else {
      open(newTabUrl)
    }
    // A vanished renderer must not turn new-tab intent into a native popup.
    return true
  }

  requestExternalAppLaunch(
    guest: Electron.WebContents,
    rawUrl: string | undefined,
    requestingUrl: () => string | null,
    initiation?: { pageInitiated: boolean; unattended: boolean }
  ): boolean {
    // Credit the requesting frame, not the trusted top-level site.
    return requestBrowserExternalAppLaunch({
      requester: guest,
      target: this.deps.guests.resolvePagePromptTarget(guest),
      rawUrl,
      requestingUrl,
      ...initiation
    })
  }

  reportRouteGuestPopupBlocked(input: { openerWebContentsId: number; url: string }): void {
    this.deps.guestEvents.reportPopup(input.openerWebContentsId, {
      origin: safeOrigin(input.url),
      action: 'blocked'
    })
  }

  private tryConsumePageInitiatedTab(rootId: number): boolean {
    const map = this.tabBudgetByRootGuestId
    const budget = map.get(rootId) ?? createPageInitiatedTabBudget()
    map.set(rootId, budget)
    return budget.tryConsume(Date.now())
  }
}
