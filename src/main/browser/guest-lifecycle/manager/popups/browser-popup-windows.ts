import type { BrowserPageInputCredit } from '../../../routing/input-ownership/browser-page-input-credit'
import { safeOrigin } from '../../browser-event-origin'
import type { BrowserPageEvents } from '../../page-activity/browser-page-events'
import type {
  PopupOwnerContext,
  ServerPagePopupPresentation
} from '../../popups/browser-popup-ownership'
import { browserPopupPageId } from '../../popups/browser-popup-page-id'
import type { PopupChildWindowOptions } from '../../popups/presentation/browser-popup-window-contract'
import { openPopupWithOriginBar } from '../../popups/presentation/popup-origin-bar-window'
import { installBrowserJavaScriptDialogs } from '../../prompts/browser-javascript-dialogs'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageControl } from '../control/browser-page-control'
import { watchBrowserPopupSiteFrameRemoval } from '../navigation/browser-guest-frame-user-agent-demand'
import type {
  BrowserGuestDirectory,
  BrowserGuestLookup
} from '../registration/browser-guest-directory'
import type { BrowserGuestStateNotices } from '../rows/browser-guest-state-notices'

type BrowserPopupWindowsDeps = {
  guests: Pick<
    BrowserGuestLookup,
    | 'policyAttachedGuestIds'
    | 'offscreenGuestIds'
    | 'worktreeIdByPageId'
    | 'popupOwner'
    | 'owningPageId'
    | 'isListedAsServerPage'
  > &
    Pick<BrowserGuestDirectory, 'markViewerStreamed'>
  /** Installs the policies every guest gets on a popup, owned by the tab that opened it. */
  attachGuestPolicies: (guest: Electron.WebContents, owner: PopupOwnerContext | null) => void
  control: Pick<BrowserPageControl, 'inheritAgentLead'>
  inputCredit: Pick<BrowserPageInputCredit, 'consumePopup'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'reportPopup'>
  pageEvents: Pick<BrowserPageEvents, 'emit'>
  notices: Pick<BrowserGuestStateNotices, 'worktreeChanged'>
}

/** The child windows a guest's page opened: owned by its tab, closed with it, listed for viewers. */
export class BrowserPopupWindows {
  private serverPagePopupPresenter: ((popup: ServerPagePopupPresentation) => void) | null = null

  constructor(private readonly deps: BrowserPopupWindowsDeps) {}

  setServerPagePopupPresenter(
    presenter: ((popup: ServerPagePopupPresentation) => void) | null
  ): void {
    this.serverPagePopupPresenter = presenter
  }

  // A popup window's iframes run no guest preload, so removed site iframes are checked for here.
  attachPopupGuestPolicies(
    contents: Electron.WebContents,
    owner: PopupOwnerContext | null,
    shownToViewers = false
  ): void {
    const fresh = !this.deps.guests.policyAttachedGuestIds.has(contents.id)
    this.deps.attachGuestPolicies(contents, owner)
    if (fresh) {
      watchBrowserPopupSiteFrameRemoval(contents)
      if (
        owner &&
        shownToViewers &&
        !this.deps.guests.offscreenGuestIds.has(owner.rootGuestWebContentsId)
      ) {
        this.deps.guests.markViewerStreamed(contents.id)
      }
      if (owner && this.deps.guests.isListedAsServerPage(contents.id)) {
        this.publishServerPagePopup(contents, owner)
      }
    }
  }

  createPopupChildWindowWithOriginBar(
    openerGuest: Electron.WebContents,
    targetUrl: string,
    options: PopupChildWindowOptions,
    shownToViewers = false
  ): Electron.WebContents {
    const popup = openPopupWithOriginBar(options, targetUrl, (contents) => {
      const owner =
        openerGuest.isDestroyed() || contents.session !== openerGuest.session
          ? null
          : this.deps.guests.popupOwner(openerGuest.id)
      if (!owner) {
        return false
      }
      this.attachPopupGuestPolicies(contents, owner, shownToViewers)
      this.deps.control.inheritAgentLead(openerGuest.id, contents.id)
      return true
    })
    const opened = Boolean(options.webContents || options.nativeWindow || options.loadInitialUrl)
    this.deps.guestEvents.reportPopup(openerGuest.id, {
      origin: safeOrigin(targetUrl),
      action: opened ? 'opened-in-orca' : 'blocked'
    })
    const ownerTabId = this.deps.guests.owningPageId(openerGuest.id)
    if (opened && ownerTabId) {
      this.deps.pageEvents.emit(ownerTabId, {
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

  reportRouteGuestPopupOpened(input: { openerWebContentsId: number; url: string }): void {
    const ownerTabId = this.deps.guests.owningPageId(input.openerWebContentsId)
    if (ownerTabId) {
      this.deps.pageEvents.emit(ownerTabId, {
        kind: 'popup',
        action: 'window',
        origin: safeOrigin(input.url)
      })
    }
  }

  // A server page's popup is listed as a tab; the paired client whose click opened it moves to it.
  private publishServerPagePopup(contents: Electron.WebContents, owner: PopupOwnerContext): void {
    const worktreeId = this.deps.guests.worktreeIdByPageId.get(owner.browserTabId)
    if (!worktreeId) {
      return
    }
    // Hidden on the server, so its viewers and agents answer its dialogs, as for the page itself.
    installBrowserJavaScriptDialogs(contents, () => null)
    // The opener may already be unregistered when its close takes the popup down.
    contents.once('destroyed', () => this.deps.notices.worktreeChanged(worktreeId))
    this.deps.notices.worktreeChanged(worktreeId)
    const pairedDeviceId = this.deps.inputCredit.consumePopup(owner.browserTabId)
    if (pairedDeviceId) {
      this.serverPagePopupPresenter?.({
        worktreeId,
        browserPageId: browserPopupPageId(contents.id),
        pairedDeviceId
      })
    }
  }
}
