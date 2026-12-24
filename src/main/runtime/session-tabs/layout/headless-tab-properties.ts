import {
  renameStructuredSessionTab,
  type SessionTabProps
} from '../chat/structured-session-tab-rename'
import { windowOwns } from '../person/person-workspace-target'
import { resolveMobileSessionHostTabId } from './mobile-session-tab-order'
import { HeadlessPaneMoves } from './headless-pane-move-to-new-tab'
import { OrcaRuntimeWithCloseHeadlessMobileTerminalTab } from '../terminal-retirement/headless-terminal-tab-close'
import { recordPtySurface } from '../../terminal/surface/pty-recorded-surface-topology'
import { botHomePinRefusal, tabListHomeSessionId } from '../chat/bot-home-snapshot'

export abstract class RuntimeHeadlessTabProperties extends OrcaRuntimeWithCloseHeadlessMobileTerminalTab {
  readonly headlessPaneMoves = new HeadlessPaneMoves(this.savedHeadlessTabs, {
    explicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
    resolveWorktreeId: async (selector) => (await this.resolveWorkspaceSelector(selector)).id,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    hydrateTabs: (worktreeId, options) =>
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, options),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
    livePtyIdOfPane: (paneKey) => {
      let livePtyId: string | null = null
      for (const pty of this.ptysById.values()) {
        if (pty.connected && this.paneOfPty(pty).paneKey === paneKey) {
          livePtyId = pty.ptyId
        }
      }
      return livePtyId
    },
    recordPtySurface: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      if (pty) {
        recordPtySurface(this.terminalIdentity, pty)
      }
    }
  })

  // Remote tab color/pin need persistence and live publication or the next snapshot reverts them.
  async setMobileSessionTabProps(
    worktreeSelector: string,
    args: SessionTabProps
  ): Promise<{ updated: true }> {
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    const worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    // Attached renderers own and republish props; headless writes would be overwritten.
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const hostTabId = snapshot
      ? (resolveMobileSessionHostTabId(snapshot, args.tabId) ?? args.tabId)
      : args.tabId
    // Every client, CLI and older Orca reaches this; Home stays pinned and side chats never pin.
    const pinRefusal = botHomePinRefusal(
      snapshot,
      tabListHomeSessionId(this.store, worktreeId),
      hostTabId,
      args.isPinned
    )
    if (pinRefusal) {
      throw Object.assign(new Error(pinRefusal), { code: 'capability_unsupported' })
    }
    if (
      await this.mainLayoutRenames.setTabProps(worktreeId, hostTabId, {
        color: args.color,
        isPinned: args.isPinned,
        viewMode: args.viewMode,
        customTitle: args.customTitle
      })
    ) {
      return { updated: true }
    }
    const authoritativeWindow = windowOwns(worktreeId) && this.hasAuthoritativeWindow()
    if (
      authoritativeWindow &&
      (args.color !== undefined || args.isPinned !== undefined || args.viewMode !== undefined)
    ) {
      throw Object.assign(
        new Error(
          'Tab color, pin, and view mode edits are unavailable while a desktop window owns the layout'
        ),
        { code: 'capability_unsupported' }
      )
    }
    args = await renameStructuredSessionTab(snapshot, hostTabId, args, () =>
      this.ensureStructuredAgentSessionHost()
    )
    // Sleeping/starting panes lack handles, so title edits must address the tab (#29975).
    const customTitle =
      args.customTitle === undefined ? undefined : args.customTitle?.trim() || null
    if (authoritativeWindow) {
      if (customTitle !== undefined) {
        this.notifier?.renameTerminal(hostTabId, customTitle, worktreeId)
      }
      return { updated: true }
    }
    this.savedHeadlessTabs.setProps(worktreeId, hostTabId, args)
    // Why: a live pane's own title outranks the snapshot's, so name it the way terminal.rename does.
    const liveHandles =
      customTitle === undefined
        ? []
        : this.getPtyIdsForExplicitTabClose(worktreeId, hostTabId).flatMap((ptyId) => {
            const handle = this.handleByPtyId.get(ptyId)
            return handle ? [handle] : []
          })
    for (const handle of liveHandles) {
      await this.renameTerminal(handle, customTitle ?? null)
    }
    if (customTitle !== undefined && liveHandles.length === 0) {
      this.savedHeadlessTabs.setTitle(worktreeId, hostTabId, customTitle)
    }
    // A live pane's rename above already set its title; only a paneless tab needs `title` here.
    this.publishedHeadlessTabs.setProps(worktreeId, hostTabId, {
      ...args,
      ...(customTitle !== undefined && liveHandles.length === 0
        ? {
            customTitle,
            title:
              customTitle ?? this.savedHeadlessTabs.titleWithoutCustomName(worktreeId, hostTabId)
          }
        : {})
    })
    return { updated: true }
  }
}
