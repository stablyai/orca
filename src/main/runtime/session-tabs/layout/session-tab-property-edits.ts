import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { botHomePinRefusal, tabListHomeSessionId } from '../chat/bot-home-snapshot'
import {
  renameStructuredSessionTab,
  type SessionTabProps
} from '../chat/structured-session-tab-rename'
import { windowOwns } from '../person/person-workspace-target'
import type { SessionTabEditsDeps } from '../session-tab-edits-contract'
import { resolveMobileSessionHostTabId } from './mobile-session-tab-order'
import { sessionWithTabProps } from './session-with-tab-props'

/** A client's color, pin, view mode and name of a tab: saved and published, or the next snapshot reverts them. */
export class SessionTabPropertyEdits {
  constructor(
    private readonly deps: Pick<
      SessionTabEditsDeps,
      | 'window'
      | 'host'
      | 'records'
      | 'catalog'
      | 'sessions'
      | 'browser'
      | 'tabs'
      | 'queries'
      | 'chatHost'
    >
  ) {}

  async set(worktreeSelector: string, requested: SessionTabProps): Promise<{ updated: true }> {
    const { window, catalog, tabs, queries, chatHost } = this.deps
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const hostTabId =
      (snapshot && resolveMobileSessionHostTabId(snapshot, requested.tabId)) ?? requested.tabId
    this.refuseBotHomePin(worktreeId, snapshot, hostTabId, requested.isPinned)

    const { color, isPinned, viewMode, customTitle } = requested
    const edit = { color, isPinned, viewMode, customTitle }
    if (await tabs.mainLayoutRenames.setTabProps(worktreeId, hostTabId, edit)) {
      return { updated: true }
    }
    // Attached renderers own and republish props; headless writes would be overwritten.
    const windowHoldsLayout = windowOwns(worktreeId) && window.hasAuthoritativeWindow()
    if (windowHoldsLayout) {
      refusePropsOfWindow(requested)
    }
    const props = await renameStructuredSessionTab(snapshot, hostTabId, requested, () =>
      chatHost().ensureStructuredAgentSessionHost()
    )
    // Sleeping/starting panes lack handles, so title edits must address the tab (#29975).
    const name = props.customTitle === undefined ? undefined : props.customTitle?.trim() || null
    if (windowHoldsLayout) {
      if (name !== undefined) {
        window.notifier?.renameTerminal(hostTabId, name, worktreeId)
      }
      return { updated: true }
    }
    this.save(worktreeId, hostTabId, props)
    if (name === undefined) {
      tabs.publishedHeadlessTabs.setProps(worktreeId, hostTabId, props)
      return { updated: true }
    }
    // Why: a live pane's own title outranks the snapshot's, so name it the way terminal.rename does.
    const liveHandles = this.liveHandlesOf(worktreeId, hostTabId)
    for (const handle of liveHandles) {
      await queries.renameTerminal(handle, name)
    }
    if (liveHandles.length > 0) {
      tabs.publishedHeadlessTabs.setProps(worktreeId, hostTabId, props)
      return { updated: true }
    }
    tabs.savedHeadlessTabs.setTitle(worktreeId, hostTabId, name)
    tabs.publishedHeadlessTabs.setProps(worktreeId, hostTabId, {
      ...props,
      customTitle: name,
      title: name ?? tabs.savedHeadlessTabs.titleWithoutCustomName(worktreeId, hostTabId)
    })
    return { updated: true }
  }

  // Every client, CLI and older Orca reaches this; Home stays pinned and side chats never pin.
  private refuseBotHomePin(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
    hostTabId: string,
    isPinned: boolean | undefined
  ): void {
    const homeSessionId = tabListHomeSessionId(this.deps.host.store, worktreeId)
    const refusal = botHomePinRefusal(snapshot, homeSessionId, hostTabId, isPinned)
    if (refusal) {
      throw Object.assign(new Error(refusal), { code: 'capability_unsupported' })
    }
  }

  private save(worktreeId: string, hostTabId: string, props: SessionTabProps): void {
    const { host, sessions, browser } = this.deps
    const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !host.store?.parts?.sessionSnapshots?.setWorkspaceSession) {
      return
    }
    // A browser row is named by its page; a window keys the tab's props by the saved tab.
    const savedTabId = browser.serveBrowserTabs.unifiedTabId(worktreeId, hostTabId)
    const next = sessionWithTabProps(session, worktreeId, { hostTabId, savedTabId }, props)
    if (next) {
      sessions.setWorkspaceSessionForWorktree(worktreeId, next)
    }
  }

  private liveHandlesOf(worktreeId: string, hostTabId: string): string[] {
    const { records, tabs } = this.deps
    return tabs.getPtyIdsForExplicitTabClose(worktreeId, hostTabId).flatMap((ptyId) => {
      const handle = records.handleByPtyId.get(ptyId)
      return handle ? [handle] : []
    })
  }
}

function refusePropsOfWindow({ color, isPinned, viewMode }: SessionTabProps): void {
  if (color === undefined && isPinned === undefined && viewMode === undefined) {
    return
  }
  throw Object.assign(
    new Error(
      'Tab color, pin, and view mode edits are unavailable while a desktop window owns the layout'
    ),
    { code: 'capability_unsupported' }
  )
}
