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
import {
  SESSION_TAB_NOT_FOUND_ERROR,
  type SessionTabCloseConsent
} from '#shared/workspace-layout/client-views/session-tab-close'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { toWireWorkspaceId, windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'

type MobileBrowserTabCloseHost = {
  getClientPage(pageId: string): RuntimeBrowserClientPage | undefined
  closeEngineTab(worktreeId: string, pageId: string | null | undefined): Promise<boolean>
  getAgentBridge(): Pick<AgentBrowserBridge, 'getRegisteredTabs' | 'closePopupPage'> | null
  getOffscreenBrowser(): Pick<BrowserBackend, 'closeTab'> | null
  isHeadlessOwned(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean
  getNotifier(): Pick<RuntimeNotifier, 'closeSessionTab'> | null
  getSession(worktreeId: string): WorkspaceSessionState | null
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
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
    options: SessionTabCloseConsent & { reason?: RuntimeSessionTabCloseReason },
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
    const isUserClose = options.reason === undefined || options.reason === 'user'
    if (!windowOwns(worktreeId) || !notifier) {
      if (!isUserClose) {
        return false
      }
      if (
        await this.savedTabs.close(worktreeId, pageId ?? tab.id, options.force, Boolean(pageId))
      ) {
        return true
      }
      throw new Error('runtime_unavailable')
    }
    const { force, pinConfirmed } = options
    try {
      await notifier.closeSessionTab(tab.id, worktreeId, { force, pinConfirmed })
    } catch (error) {
      if (
        !isUserClose ||
        !isMissingFromWindow(error) ||
        !(await this.closeInMainLayout(worktreeId, tab, options))
      ) {
        throw error
      }
    }
    return true
  }

  /** Closes a tab its window does not hold; one with unsent notes stays, since only a window can ask about them. */
  private async closeInMainLayout(
    worktreeId: string,
    tab: RuntimeMobileSessionBrowserTab,
    { force, pinConfirmed }: SessionTabCloseConsent
  ): Promise<boolean> {
    const pages = this.host.getSession(worktreeId)?.browserPagesByWorkspace
    if (pages?.[tab.browserWorkspaceId]?.some((page) => page.annotations?.length)) {
      return false
    }
    const reply = await this.host.applyLayoutCommand({
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [tab.id],
      ...(force || pinConfirmed ? { force: true } : { refusePinned: true })
    })
    if (!reply.ok && reply.code === 'workspace_not_found') {
      return false
    }
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal) {
      throw new Error(refusal)
    }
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

function isMissingFromWindow(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === SESSION_TAB_NOT_FOUND_ERROR || error.message === 'renderer_unavailable')
  )
}
