import type { BrowserBackend } from '../../../browser/browser-backend'
import type { SavedBrowserTabClose } from './saved-browser-tab-close'
import type { RuntimeBrowserClientPage } from '../../browser/client-pages/runtime-browser-client-page'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWireWorkspaceId, windowOwns } from '../../session-tabs/person/person-workspace-target'

export type MobileBrowserTabCloseHost = {
  getClientPage(pageId: string): RuntimeBrowserClientPage | undefined
  closeEngineTab(worktreeId: string, pageId: string | null | undefined): Promise<boolean>
  getAgentBridge(): Pick<AgentBrowserBridge, 'getRegisteredTabs' | 'closePopupPage'> | null
  getOffscreenBrowser(): Pick<BrowserBackend, 'closeTab'> | null
  isHeadlessOwned(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean
  getNotifier(): Pick<RuntimeNotifier, 'closeSessionTab'> | null
  retireRow(worktreeId: string, pageId: string): void
}

/** Closes a listed browser tab in whichever browser runs it, else in the saved layout. */
export class MobileBrowserTabClose {
  constructor(
    private readonly host: MobileBrowserTabCloseHost,
    private readonly savedTabs: SavedBrowserTabClose
  ) {}

  /** Close a browser row in a mobile session snapshot; returns false if refused for non-user lifecycle echoes. */
  async close(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab,
    options: { force?: boolean; reason?: RuntimeSessionTabCloseReason },
    closeClientPage: (params: { worktree: string; page: string }) => Promise<unknown>
  ): Promise<boolean> {
    const pageId = tab.browserPageId
    const clientPage = pageId ? this.host.getClientPage(pageId) : undefined
    if (clientPage) {
      await closeClientPage({
        worktree: `id:${toWireWorkspaceId(clientPage.workspaceId)}`,
        page: clientPage.browserPageId
      })
      return true
    }
    if (await this.host.closeEngineTab(worktreeId, pageId)) {
      return true
    }
    if (pageId && browserPopupPageWebContentsId(pageId) !== null) {
      const bridge = this.host.getAgentBridge()
      if (bridge?.getRegisteredTabs(worktreeId).has(pageId)) {
        await bridge.closePopupPage?.(pageId).catch(() => {})
      }
      this.host.retireRow(worktreeId, pageId)
      return true
    }
    if (this.isOffscreen(snapshot, tab)) {
      await this.host
        .getOffscreenBrowser()!
        .closeTab(pageId!)
        .catch(() => {})
      this.host.retireRow(worktreeId, pageId!)
      return true
    }
    const notifier = this.host.getNotifier()
    if (!windowOwns(worktreeId) || !notifier?.closeSessionTab) {
      if (options.reason !== undefined && options.reason !== 'user') {
        return false
      }
      if (
        await this.savedTabs.close(worktreeId, pageId ?? tab.id, options.force, Boolean(pageId))
      ) {
        return true
      }
      throw new Error('runtime_unavailable')
    }
    await notifier.closeSessionTab(tab.id, worktreeId, { force: options.force })
    return true
  }

  private isOffscreen(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean {
    if (!this.host.getOffscreenBrowser() || !tab.browserPageId) {
      return false
    }
    return this.host.isHeadlessOwned(snapshot, tab)
  }
}
