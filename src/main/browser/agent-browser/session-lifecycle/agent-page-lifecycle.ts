import { browserPageEmulation } from '../../cdp/commands/browser-page-emulation'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { AgentPageRouting } from '../session-routing/agent-page-routing'
import type { AgentPageTargets } from '../session-routing/agent-page-targets'
import type { RegisteredBrowserPages } from '../session-routing/registered-browser-pages'
import { ORCA_TAB_SESSION_PREFIX } from './agent-browser-session-name'
import type { AgentBrowserSessions } from './agent-browser-sessions'
import type { AgentPageInterceptRoutes } from './agent-page-intercept-routes'

type AgentPageLifecycleHost = {
  browserManager: Pick<BrowserManager, 'getGuestWebContentsId' | 'getWorktreeIdForTab'> & {
    control: Pick<BrowserManager['control'], 'handOverAgentActivity'>
  }
  pages: Pick<RegisteredBrowserPages, 'findPopupPage' | 'getWebContents' | 'resolveTabIdSafe'>
  routing: Pick<AgentPageRouting, 'retarget' | 'route' | 'routedPage'>
  targets: Pick<AgentPageTargets, 'selectFallbackRoutedPage'>
  sessions: Pick<AgentBrowserSessions, 'destroy' | 'get'>
  interceptRoutes: Pick<AgentPageInterceptRoutes, 'forgetPage' | 'hasRoutes'>
  tabsChanged: (worktreeId?: string) => void
}

/** Moves the agent off pages, popups and guests that go away, and ends their helper sessions. */
export class AgentPageLifecycle {
  private readonly watchedPopupWebContentsIds = new Set<number>()

  constructor(private readonly host: AgentPageLifecycleHost) {}

  async onTabClosed(webContentsId: number): Promise<void> {
    const { browserManager, pages, routing, targets } = this.host
    const browserPageId = pages.resolveTabIdSafe(webContentsId)
    const owningWorktreeId = browserPageId
      ? browserManager.getWorktreeIdForTab(browserPageId)
      : undefined
    if (browserPageId) {
      let nextWorktreePageId: string | null = null
      if (owningWorktreeId && routing.routedPage(owningWorktreeId) === browserPageId) {
        nextWorktreePageId = targets.selectFallbackRoutedPage(owningWorktreeId, browserPageId)
      }
      if (routing.routedPage(undefined) === browserPageId) {
        routing.route(undefined, nextWorktreePageId)
      }
      await this.onPageClosed(browserPageId)
    }
    this.host.tabsChanged(owningWorktreeId)
  }

  /** Offscreen backends unregister guests before cleanup, so close by page ID. */
  async onPageClosed(browserPageId: string): Promise<void> {
    // Intercept routes outlive a freed guest but not a closed page.
    this.host.routing.retarget(browserPageId, null)
    browserPageEmulation.onPageClosed(browserPageId)
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    this.host.interceptRoutes.forgetPage(sessionName)
    await this.host.sessions.destroy(sessionName)
  }

  /** The agent routed requests or is capturing HAR on this page; freeing the page would drop both. */
  holdsPageNetworkState(browserPageId: string): boolean {
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    const session = this.host.sessions.get(sessionName)
    return session?.activeCapture === true || this.host.interceptRoutes.hasRoutes(sessionName)
  }

  async onProcessSwap(
    browserPageId: string,
    _newWebContentsId: number,
    _previousWebContentsId?: number
  ): Promise<void> {
    // Process swaps preserve page IDs, and so routes, but replace the guest and its session.
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    const owningWorktreeId = this.host.browserManager.getWorktreeIdForTab(browserPageId)
    await this.host.sessions.destroy(sessionName)
    this.host.tabsChanged(owningWorktreeId ?? undefined)
  }

  // A closed popup ends its session and hands the agent back to its opener, not the first listed tab.
  watchPopupClose(webContentsId: number): void {
    if (this.watchedPopupWebContentsIds.has(webContentsId)) {
      return
    }
    const popup = this.host.pages.findPopupPage(webContentsId)
    const contents = popup ? this.host.pages.getWebContents(webContentsId) : null
    if (!popup || !contents) {
      return
    }
    this.watchedPopupWebContentsIds.add(webContentsId)
    contents.once('destroyed', () => {
      const { browserManager, routing, sessions } = this.host
      this.watchedPopupWebContentsIds.delete(webContentsId)
      // A person's tab pick held while the agent drove the popup must keep waiting on the opener.
      if (
        browserManager.getGuestWebContentsId(popup.openerBrowserPageId) !== null &&
        routing.retarget(popup.browserPageId, popup.openerBrowserPageId)
      ) {
        browserManager.control.handOverAgentActivity(popup.browserPageId, popup.openerBrowserPageId)
      }
      const closeSession = (): void => void this.onPageClosed(popup.browserPageId)
      // The click that makes a popup close itself reports its own result, not a kill.
      const running = sessions.get(
        `${ORCA_TAB_SESSION_PREFIX}${popup.browserPageId}`
      )?.activeProcess
      if (running) {
        running.once('close', closeSession)
      } else {
        closeSession()
      }
    })
  }
}
