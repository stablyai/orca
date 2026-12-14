import { normalizeExternalBrowserUrl } from '../../../../../shared/browser/navigation/browser-url'
import {
  trackBrowserGuestInputGesture,
  type ObservedBrowserGuestGesture
} from '../../input/browser-guest-input-gesture'
import {
  isNewBrowserTabPopupIntent,
  isSystemBrowserChordPopupRequest,
  waitsForPopupOpener,
  normalizeBrowserPopupUrl,
  type NewBrowserTabPopupRequest
} from '../../popups/browser-popup-new-tab-intent'
import { openPopupInSystemBrowser } from '../../popups/browser-popup-system-browser'
import { safeOrigin } from '../../browser-event-origin'
import { isRejectedNativeBrowserPopup } from '../../popups/presentation/browser-popup-native-window'
import { openPopupWithOriginBar } from '../../popups/presentation/popup-origin-bar-window'
import type { PopupChildWindowOptions } from '../../popups/presentation/browser-popup-window-contract'
import { BrowserManagerNavigation } from '../navigation/browser-manager-navigation'
import type {
  PopupOwnerContext,
  ServerPagePopupPresentation
} from '../../popups/browser-popup-ownership'
import { browserPopupPageId } from '../../popups/browser-popup-page-id'
import { watchBrowserPopupSiteFrameRemoval } from '../navigation/browser-guest-frame-user-agent-demand'
import { isBrowserRouteGuestPopup } from '../../../routing/guest-authority/browser-route-guest-popup-ownership'
import { requestBrowserExternalAppLaunch } from '../../prompts/browser-external-app-launch'
import { installBrowserJavaScriptDialogs } from '../../prompts/browser-javascript-dialogs'
import {
  isLocalFileLinkFromLocalPage,
  openLocalFileLinkAfterCheck
} from './browser-local-file-link-policy'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from '../../popups/browser-guest-noopener-popup'

export abstract class BrowserManagerGuestPopupPolicy extends BrowserManagerNavigation {
  private serverPagePopupPresenter: ((popup: ServerPagePopupPresentation) => void) | null = null

  setServerPagePopupPresenter(
    presenter: ((popup: ServerPagePopupPresentation) => void) | null
  ): void {
    this.serverPagePopupPresenter = presenter
  }

  protected installGuestPopupPolicy(guest: Electron.WebContents): () => void {
    const gesture = trackBrowserGuestInputGesture(guest, {
      isAgentCommandShownHere: (guestId) => this.isAgentCommandShownHere(guestId),
      onActivatingInput: (byAgent) => {
        this.creditPageInput(guest.id)
        if (!byAgent) {
          this.releaseAgentLead(guest.id)
        }
      }
    })
    const handleDidCreateWindow = (window: Electron.BrowserWindow): void => {
      // Popups inherit ownership without replacing the primary guest registration.
      if (isRejectedNativeBrowserPopup(window) || isBrowserRouteGuestPopup(window.webContents.id)) {
        return
      }
      this.attachPopupGuestPolicies(window.webContents, this.resolvePopupOwnerContext(guest.id))
      this.inheritAgentLead(guest.id, window.webContents.id)
    }
    guest.on('did-create-window', handleDidCreateWindow)
    guest.setWindowOpenHandler(({ url, frameName, disposition, postBody, features, referrer }) => {
      // Spend activation even on popups so it cannot fund a later tab.
      const observed = gesture.consume()
      const request = { url, frameName, disposition, postBody, features }
      const noOpener = resolveGuestNoOpenerPopup({ source: guest, gesture, ...request, features })
      const externalUrl = normalizeExternalBrowserUrl(url)
      const browserTabId = this.resolvePopupOwnerContext(guest.id)?.browserTabId ?? null
      // A server page's popup, or one opened by a paired viewer's click on a streamed desktop page,
      // reaches viewers as a streamed tab and stays hidden on the host's screen.
      const shownToViewers =
        this.isListedAsServerPage(guest.id) ||
        Boolean(browserTabId && this.pageInputCredit.peekPopup(browserTabId))
      const openExternal = (targetUrl: string): void => {
        openPopupInSystemBrowser(targetUrl, (origin) =>
          this.forwardOrQueuePopupEvent(guest.id, { origin, action: 'opened-external' })
        )
      }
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
        return buildManagedGuestChildPopupResponse({
          guest,
          url,
          frameName,
          disposition,
          features,
          referrer,
          noOpener,
          shownToViewers,
          // Only the desktop user's own click may bring a popup forward; agents and late opens wait.
          showWhenAppActive: observed?.byAgent !== false,
          hasOwner: () => Boolean(this.resolvePopupOwnerContext(guest.id)),
          tryOpenAsTabWithoutOpener: (childOpener) =>
            this.openNewTabPopup(guest, request, observed, childOpener),
          createChildWindow: (options) =>
            this.createPopupChildWindowWithOriginBar(guest, url, options, shownToViewers)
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
        this.forwardOrQueuePopupEvent(guest.id, { origin: safeOrigin(url), action: 'blocked' })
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
    const ownerContext = this.resolvePopupOwnerContext(guest.id)
    const newTabUrl =
      normalizeExternalBrowserUrl(request.url) ??
      (isLocalFileLinkFromLocalPage(guest, request.url) ? request.url : null)
    const answersAsTab =
      childOpener === undefined
        ? isNewBrowserTabPopupIntent(request) && !waitsForPopupOpener(request, observed, options)
        : // The created child bypassed the initial intent check, so re-apply it: a noopener OAuth
          // popup has no opener by design but must still stay a popup.
          childOpener === null && isNewBrowserTabPopupIntent(request)
    if (!ownerContext || !newTabUrl || !answersAsTab) {
      return false
    }
    // Scripted opens persist as tabs, so opens without observed input consume a budget.
    if (!observed && !this.tryConsumePageInitiatedTab(ownerContext.rootGuestWebContentsId)) {
      this.forwardOrQueuePopupEvent(guest.id, { origin: safeOrigin(newTabUrl), action: 'blocked' })
      return true
    }
    const agentOpened = observed?.byAgent !== false && this.isAgentLeadingGuest(guest.id)
    const open = (url: string): void => {
      // A new tab's download would miss the agent's `download` claim, so save the link here.
      if (this.isAwaitingDownloadFrom(guest.id, ownerContext.rootGuestWebContentsId)) {
        guest.downloadURL(url)
      } else if (
        this.openLinkInOrcaTab(
          ownerContext.browserTabId,
          url,
          request.disposition !== 'background-tab',
          agentOpened
        )
      ) {
        this.forwardOrQueuePopupEvent(guest.id, {
          origin: safeOrigin(url),
          action: 'opened-in-orca'
        })
      }
    }
    if (/^file:/i.test(newTabUrl)) {
      void openLocalFileLinkAfterCheck(guest, newTabUrl, {
        open,
        reportBlocked: () =>
          this.forwardOrQueuePopupEvent(guest.id, {
            origin: safeOrigin(newTabUrl),
            action: 'blocked'
          }),
        isOwnerCurrent: () =>
          this.resolvePopupOwnerContext(guest.id)?.browserTabId === ownerContext.browserTabId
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
      target: this.resolvePagePromptTarget(guest),
      rawUrl,
      requestingUrl,
      ...initiation
    })
  }

  reportRouteGuestPopupBlocked(input: { openerWebContentsId: number; url: string }): void {
    this.forwardOrQueuePopupEvent(input.openerWebContentsId, {
      origin: safeOrigin(input.url),
      action: 'blocked'
    })
  }

  // A popup window's iframes run no guest preload, so removed site iframes are checked for here.
  private attachPopupGuestPolicies(
    contents: Electron.WebContents,
    owner: PopupOwnerContext | null,
    shownToViewers = false
  ): void {
    const fresh = !this.policyAttachedGuestIds.has(contents.id)
    this.attachGuestPolicies(contents, owner)
    if (fresh) {
      watchBrowserPopupSiteFrameRemoval(contents)
      if (owner && shownToViewers && !this.offscreenGuestIds.has(owner.rootGuestWebContentsId)) {
        this.viewerStreamedPopupGuestIds.add(contents.id)
      }
      if (owner && this.isListedAsServerPage(contents.id)) {
        this.publishServerPagePopup(contents, owner)
      }
    }
  }

  /** An agent's command drives the guest's page on this desktop; a Server page is shown to its viewers instead. */
  isAgentCommandShownHere(guestWebContentsId: number): boolean {
    return (
      !this.isListedAsServerPage(guestWebContentsId) &&
      this.isAgentCommandRunning(guestWebContentsId)
    )
  }

  isListedAsServerPage(guestWebContentsId: number): boolean {
    const rootGuestId =
      this.popupOwnerContextByGuestId.get(guestWebContentsId)?.rootGuestWebContentsId ??
      guestWebContentsId
    return (
      this.viewerStreamedPopupGuestIds.has(guestWebContentsId) ||
      this.offscreenGuestIds.has(rootGuestId)
    )
  }

  protected notifyWorktreeBrowserGuestStateChanged(worktreeId: string): void {
    // Isolate listener exceptions from Electron event dispatch.
    try {
      this.browserGuestStateChangedListener?.(worktreeId)
    } catch (error) {
      console.error('[browser-manager] browserGuestStateChanged listener failed', error)
    }
  }

  // A server page's popup is listed as a tab; the paired client whose click opened it moves to it.
  private publishServerPagePopup(contents: Electron.WebContents, owner: PopupOwnerContext): void {
    const worktreeId = this.worktreeIdByTabId.get(owner.browserTabId)
    if (!worktreeId) {
      return
    }
    // Hidden on the server, so its viewers and agents answer its dialogs, as for the page itself.
    installBrowserJavaScriptDialogs(contents, () => null)
    // The opener may already be unregistered when its close takes the popup down.
    contents.once('destroyed', () => this.notifyWorktreeBrowserGuestStateChanged(worktreeId))
    this.notifyWorktreeBrowserGuestStateChanged(worktreeId)
    const pairedDeviceId = this.pageInputCredit.consumePopup(owner.browserTabId)
    if (pairedDeviceId) {
      this.serverPagePopupPresenter?.({
        worktreeId,
        browserPageId: browserPopupPageId(contents.id),
        pairedDeviceId
      })
    }
  }

  protected createPopupChildWindowWithOriginBar(
    openerGuest: Electron.WebContents,
    targetUrl: string,
    options: PopupChildWindowOptions,
    shownToViewers = false
  ): Electron.WebContents {
    const popup = openPopupWithOriginBar(options, targetUrl, (contents) => {
      const owner =
        openerGuest.isDestroyed() || contents.session !== openerGuest.session
          ? null
          : this.resolvePopupOwnerContext(openerGuest.id)
      if (!owner) {
        return false
      }
      this.attachPopupGuestPolicies(contents, owner, shownToViewers)
      this.inheritAgentLead(openerGuest.id, contents.id)
      return true
    })
    const opened = Boolean(options.webContents || options.nativeWindow || options.loadInitialUrl)
    this.forwardOrQueuePopupEvent(openerGuest.id, {
      origin: safeOrigin(targetUrl),
      action: opened ? 'opened-in-orca' : 'blocked'
    })
    const ownerTabId = this.resolveBrowserTabIdForGuestWebContentsId(openerGuest.id)
    if (opened && ownerTabId) {
      this.pageEvents.emit(ownerTabId, {
        kind: 'popup',
        action: 'window',
        origin: safeOrigin(targetUrl)
      })
    }
    // Close session-bearing popups with their owning guest to avoid orphan windows.
    const closePopupWithOpener = (): void => popup.close()
    openerGuest.once('destroyed', closePopupWithOpener)
    popup.onClosed(() => {
      if (!openerGuest.isDestroyed()) {
        openerGuest.off('destroyed', closePopupWithOpener)
      }
    })
    return popup.contentWebContents
  }
}
