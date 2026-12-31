import { webContents } from 'electron'
import {
  focusGuardUnavailableError,
  guardPaneFocusForAgentInput
} from '../../../cdp/input/agent-input-focus-guard'
import {
  BrowserAgentActivity,
  type AgentCommandLease,
  type AgentPointerInput
} from '../../page-activity/browser-agent-activity'
import type { BrowserPageEvents } from '../../page-activity/browser-page-events'
import type { BrowserPageInputCredit } from '../../../routing/input-ownership/browser-page-input-credit'
import { browserPopupPageWebContentsId } from '../../popups/browser-popup-page-id'
import { resolveBrowserRouteGuestPopupOpener } from '../../../routing/guest-authority/browser-route-guest-popup-ownership'
import type { RpcCallerIdentity } from '../../../../runtime/rpc/callers/rpc-caller-identity'
import { printForBrowserViewer } from '../../prompts/browser-print-viewers'
import {
  clearStreamedBrowserClipboardCreditForCaller,
  clearStreamedBrowserClipboardCreditOnAgentWithdraw
} from '../../input/browser-streamed-clipboard-rpc'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserListedPages } from '../registration/browser-listed-pages'
import type { BrowserGuestStateNotices } from '../rows/browser-guest-state-notices'

/** Who drives each page: the agent leading it, or the person whose input took it back. */
export class BrowserPageControl {
  private readonly agentActivity: BrowserAgentActivity
  // Guests an agent command targeted since the desktop user last gave them input.
  private readonly agentLedGuestIds = new Set<number>()
  private agentLeadListener: ((guestWebContentsId: number, led: boolean) => void) | null = null

  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      | 'guestIdByPageId'
      | 'worktreeIdByPageId'
      | 'popupOwnerByGuestId'
      | 'policyAttachedGuestIds'
      | 'rendererForPage'
      | 'owningPageId'
      | 'isListedAsServerPage'
      | 'guestIdsInTab'
    >,
    private readonly listedPages: Pick<
      BrowserListedPages,
      'listedPageId' | 'popupPageGuestId' | 'getOwningTabIdForPage' | 'getWorktreeIdForTab'
    >,
    private readonly inputCredit: Pick<
      BrowserPageInputCredit,
      'idle' | 'withdraw' | 'during' | 'isRunningPersonCommand' | 'creditInput' | 'printer'
    >,
    private readonly pageEvents: Pick<BrowserPageEvents, 'emit'>,
    private readonly notices: Pick<BrowserGuestStateNotices, 'guestChanged'>
  ) {
    this.agentActivity = new BrowserAgentActivity({
      pageIdForGuest: (guestWebContentsId) => this.guests.owningPageId(guestWebContentsId),
      rendererForPage: (browserPageId) => this.guests.rendererForPage(browserPageId),
      worktreeForPage: (browserPageId) => this.guests.worktreeIdByPageId.get(browserPageId) ?? null,
      // A server page's row carries the agent mark to viewers on other machines.
      onPageActiveChanged: (browserPageId) => {
        const guestId =
          this.guests.guestIdByPageId.get(browserPageId) ??
          browserPopupPageWebContentsId(browserPageId)
        if (guestId !== null) {
          this.notices.guestChanged(guestId)
        }
      }
    })
  }

  endAgentOnPage(browserPageId: string): void {
    this.agentActivity.end(browserPageId)
  }

  /** Shutdown only: no lead listener is told. */
  forgetAgentLeads(): void {
    this.agentLedGuestIds.clear()
  }

  /** Holds the page's agent marking for one queued command, from queueing until it settles. */
  beginAgentCommand(browserPageId: string): AgentCommandLease {
    const lease = this.agentActivity.beginCommand(browserPageId)
    if (!lease.agent) {
      return lease
    }
    this.leadAgentOnPage(browserPageId)
    return {
      ...lease,
      // A person's input queued ahead may have taken the page back; the agent leads again as it acts,
      // and what the page does from here (a timed print, a popup) is not that input's.
      run: (execute) =>
        lease.run(() => {
          this.leadAgentOnPage(browserPageId)
          this.withdrawPageInputCredit(browserPageId)
          return execute()
        })
    }
  }

  private withdrawPageInputCredit(browserPageId: string): void {
    const pageGuestId =
      this.guests.guestIdByPageId.get(browserPageId) ?? browserPopupPageWebContentsId(browserPageId)
    const ownerTabId = pageGuestId === null ? null : this.guests.owningPageId(pageGuestId)
    this.inputCredit.withdraw(ownerTabId ?? browserPageId)
    const guests = [pageGuestId, ...(ownerTabId ? this.guests.guestIdsInTab(ownerTabId) : [])]
    clearStreamedBrowserClipboardCreditOnAgentWithdraw(guests, ownerTabId, (id) =>
      this.guests.owningPageId(id)
    )
  }

  private leadAgentOnPage(browserPageId: string): void {
    const pageGuestId =
      this.guests.guestIdByPageId.get(browserPageId) ?? browserPopupPageWebContentsId(browserPageId)
    // An SSH route popup has no guest policies, so its opener carries the lead.
    const guestId =
      pageGuestId === null
        ? null
        : (resolveBrowserRouteGuestPopupOpener(pageGuestId) ?? pageGuestId)
    // Only attached guests, whose teardown releases the lead.
    if (guestId !== null && this.guests.policyAttachedGuestIds.has(guestId)) {
      this.leadAgent(guestId)
    }
  }

  /** Tells the page's frames when the agent takes or gives up its lead, so they can refuse system dialogs. */
  setAgentLeadListener(
    listener: ((guestWebContentsId: number, led: boolean) => void) | null
  ): void {
    this.agentLeadListener = listener
  }

  private leadAgent(guestWebContentsId: number): void {
    if (!this.agentLedGuestIds.has(guestWebContentsId)) {
      this.agentLedGuestIds.add(guestWebContentsId)
      this.agentLeadListener?.(guestWebContentsId, true)
    }
  }

  /** A popup opened from a page the agent leads starts led too. */
  inheritAgentLead(openerWebContentsId: number, popupWebContentsId: number): void {
    if (
      this.agentLedGuestIds.has(openerWebContentsId) &&
      this.guests.policyAttachedGuestIds.has(popupWebContentsId)
    ) {
      this.leadAgent(popupWebContentsId)
    }
  }

  /** A person's own input takes the page back from the agent. */
  releaseAgentLead(guestWebContentsId: number): void {
    if (this.agentLedGuestIds.delete(guestWebContentsId)) {
      this.agentLeadListener?.(guestWebContentsId, false)
    }
  }

  /** Clears the agent marking from every page this SSH host was driving. */
  endAgentCommandsFromHost(targetId: string): void {
    this.agentActivity.endForController(targetId)
  }

  /** Runs one queued page command so input it delivers is credited to its caller. */
  runPageCommand<T>(
    browserPageId: string,
    caller: RpcCallerIdentity | undefined,
    execute: () => Promise<T>
  ): Promise<T> {
    return this.inputCredit.during(browserPageId, caller, execute)
  }

  /** Input injected into this guest's page now is a person's: a paired viewer's relayed click or key press. */
  isPersonCommandRunning(guestWebContentsId: number): boolean {
    return this.inputCredit.isRunningPersonCommand(
      this.listedPages.listedPageId(guestWebContentsId)
    )
  }

  /** Credits a guest's activating input (or a DOM-activated tap) to the command delivering it, under the tab a link it opens would join. */
  creditPageInput(guestWebContentsId: number): void {
    const listedPageId = this.listedPages.listedPageId(guestWebContentsId)
    const isPersonCommand = this.inputCredit.isRunningPersonCommand(listedPageId)
    clearStreamedBrowserClipboardCreditForCaller(guestWebContentsId, isPersonCommand)
    if (this.inputCredit.idle) {
      return
    }
    const ownerTabId = this.guests.owningPageId(guestWebContentsId)
    // A viewer's click or tap arrives injected, like an agent's, but is the person's own input.
    if (isPersonCommand) {
      this.releaseAgentLead(
        resolveBrowserRouteGuestPopupOpener(guestWebContentsId) ?? guestWebContentsId
      )
      if (ownerTabId) {
        // While an agent command runs in the tab, what the page prints may be that command's.
        this.inputCredit.creditInput(ownerTabId, listedPageId, {
          printable: () => !this.isAgentCommandRunningInTab(ownerTabId)
        })
      }
      return
    }
    if (ownerTabId) {
      this.inputCredit.withdraw(ownerTabId)
    }
  }

  /** An agent drove the page this guest shows since a person last gave it input. */
  isAgentLedGuest(guestWebContentsId: number): boolean {
    // SSH route popups skip guest policies, so they follow their opener's lead.
    return this.agentLedGuestIds.has(
      resolveBrowserRouteGuestPopupOpener(guestWebContentsId) ?? guestWebContentsId
    )
  }

  /** An agent drives the page this guest shows (a tab or a popup), or drove it since a person last gave it input. */
  isAgentLeadingGuest(guestWebContentsId: number): boolean {
    return (
      this.isAgentLedGuest(guestWebContentsId) ||
      this.isAgentUsingPage(this.listedPages.listedPageId(guestWebContentsId))
    )
  }

  /**
   * A page's print() opened no dialog here. On a server page, the device whose own input just
   * reached it saves it as a PDF; otherwise, the agent leading the page is told, as its dialog
   * would take the foreground.
   */
  reportHeldPrint(
    guestWebContentsId: number,
    frame: Electron.WebFrameMain | null,
    origin: string
  ): void {
    const ownerTabId = this.guests.owningPageId(guestWebContentsId)
    // The credit is the tab's, shared with its popups, so a print while an agent command runs on
    // any of them may be that agent's script.
    const pairedDeviceId =
      ownerTabId &&
      frame &&
      this.guests.isListedAsServerPage(guestWebContentsId) &&
      !this.isAgentCommandRunningInTab(ownerTabId)
        ? this.inputCredit.printer(ownerTabId)
        : null
    if (pairedDeviceId && frame && ownerTabId) {
      const title = webContents.fromId(guestWebContentsId)?.getTitle() ?? ''
      if (
        printForBrowserViewer(
          guestWebContentsId,
          frame,
          pairedDeviceId,
          title,
          this.guests.guestIdsInTab(ownerTabId)
        )
      ) {
        return
      }
    }
    if (!this.isAgentLedGuest(guestWebContentsId)) {
      return
    }
    // Reach a command on the popup page itself as well as one on the tab that owns it.
    const pageIds = new Set([this.listedPages.listedPageId(guestWebContentsId), ownerTabId])
    for (const pageId of pageIds) {
      if (pageId) {
        this.pageEvents.emit(pageId, { kind: 'print', origin })
      }
    }
  }

  private isAgentCommandRunningInTab(browserTabId: string): boolean {
    if (this.agentActivity.isExecuting(browserTabId)) {
      return true
    }
    for (const browserPageId of this.agentActivity.activePageIds()) {
      if (!this.agentActivity.isExecuting(browserPageId)) {
        continue
      }
      const popupId = this.listedPages.popupPageGuestId(browserPageId)
      if (
        popupId !== null &&
        this.guests.popupOwnerByGuestId.get(popupId)?.browserTabId === browserTabId
      ) {
        return true
      }
    }
    return false
  }

  handOverAgentActivity(fromPageId: string, toPageId: string): void {
    this.agentActivity.handOver(fromPageId, toPageId)
  }

  private isAgentCommandRunning(guestWebContentsId: number): boolean {
    return this.agentActivity.isExecuting(this.listedPages.listedPageId(guestWebContentsId))
  }

  /** An agent's command drives the guest's page on this desktop; a Server page is shown to its viewers instead. */
  isAgentCommandShownHere(guestWebContentsId: number): boolean {
    return (
      !this.guests.isListedAsServerPage(guestWebContentsId) &&
      this.isAgentCommandRunning(guestWebContentsId)
    )
  }

  /** The page shows "An agent is using this page": a command is queued or one settled within the idle window. */
  isAgentUsingPage(browserPageId: string): boolean {
    return this.agentActivity.isActive(browserPageId)
  }

  getAgentActivityId(browserPageId: string): string | undefined {
    return this.agentActivity.activeId(browserPageId)
  }

  /** The workspace and owning page of a page an agent is driving whose guest lives in `sess`. */
  findAgentPageInSession(
    sess: Electron.Session
  ): { worktreeId: string | null; browserPageId: string } | null {
    for (const browserPageId of this.agentActivity.activePageIds()) {
      const guestId =
        this.listedPages.popupPageGuestId(browserPageId) ??
        this.guests.guestIdByPageId.get(browserPageId)
      const guest = guestId === undefined ? undefined : webContents.fromId(guestId)
      if (guest && !guest.isDestroyed() && guest.session === sess) {
        return {
          worktreeId: this.listedPages.getWorktreeIdForTab(browserPageId) ?? null,
          browserPageId: this.listedPages.getOwningTabIdForPage(browserPageId)
        }
      }
    }
    return null
  }

  /** A stream viewer draws the agent's pointer on the page until the returned stop runs. */
  watchAgentCursor(
    browserPageId: string,
    listener: Parameters<BrowserAgentActivity['watchCursor']>[1]
  ): () => void {
    return this.agentActivity.watchCursor(browserPageId, listener)
  }

  // Show the agent's pointer landing before the input it precedes reaches the page.
  showAgentPointer(guest: Electron.WebContents, input: AgentPointerInput): Promise<void> {
    return this.agentActivity.showPointer(guest, input)
  }

  // Agent input moves Chromium focus into the guest; the pane restores the user's focus.
  guardUserFocusForAgentInput(guestWebContentsId: number): Promise<() => void> {
    const browserPageId = this.guests.owningPageId(guestWebContentsId)
    if (!browserPageId) {
      return Promise.reject(focusGuardUnavailableError('missing_page'))
    }
    const renderer = this.guests.rendererForPage(browserPageId)
    if (!renderer) {
      return Promise.reject(focusGuardUnavailableError('missing_renderer'))
    }
    return guardPaneFocusForAgentInput(renderer, browserPageId)
  }
}
