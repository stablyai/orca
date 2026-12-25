// COMPAT(session-tabs-clients): translates session.tabs renames and tab props into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Main-owned terminal names/props use layout commands for every view; null/false retains legacy routing for other workspaces.
import type {
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { paneTitlesForDesktopWindow } from '../publication/desktop-pane-title-forwarding'
import { botHomeChatPinRefusal, type botHomeSessionId } from '../chat/bot-home-snapshot'
import { renameStructuredSessionConversation } from '../chat/structured-session-tab-rename'

type MainOwnedPane = {
  worktreeId: string
  tabId: string
  leafId: string
  pty: RuntimePtyWorktreeRecord | null
}

export type PaneLayoutEdit = {
  tabId: string
  root: TerminalPaneLayoutNode | null
  expandedLeafId: string | null
  chatLeafId?: string | null
  titlesByLeafId?: Record<string, string>
  renamedLeafIds?: string[]
}

export type MainLayoutRenamesHost = {
  mainSurfaces(): ReturnType<typeof startedMainTerminalSurfaces>
  livePtyOfHandle(handle: string): RuntimePtyWorktreeRecord | null
  /** Throws while the window's graph is not ready. */
  liveLeafOfHandle(handle: string): Pick<MainOwnedPane, 'worktreeId' | 'tabId' | 'leafId'>
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  touchPtyTabs(ptyId: string): void
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  getSession(worktreeId: string): WorkspaceSessionState | null | undefined
  homeSessionId(worktreeId: string): ReturnType<typeof botHomeSessionId>
  ensureChatHost(): Promise<void>
}

/** Names and tab props of the terminals and chats main's layout holds. */
export class MainLayoutRenames {
  constructor(private readonly host: MainLayoutRenamesHost) {}

  /** The pane a handle names in main's layout: its live terminal's pane, else the graph's. */
  private mainOwnedPaneOfHandle(handle: string): MainOwnedPane | null {
    const surfaces = this.host.mainSurfaces()
    if (!surfaces) {
      return null
    }
    // The graph takes main's latest panes first, so a handle names what main holds now.
    surfaces.republish()
    const pty = this.host.livePtyOfHandle(handle)
    // liveLeafOfHandle checks the graph is ready first, so a reload fails as today's rename.
    const pane = pty ? surfaces.findPaneForPty(pty.ptyId) : this.host.liveLeafOfHandle(handle)
    return pane &&
      surfaces.ownsWorkspace(pane.worktreeId) &&
      surfaces.panesOfTab(pane.tabId).some((entry) => entry.leafId === pane.leafId)
      ? { worktreeId: pane.worktreeId, tabId: pane.tabId, leafId: pane.leafId, pty }
      : null
  }

  /** The tab's panes when main's layout holds it as a terminal tab of an owned workspace. */
  private mainOwnedTabPanes(worktreeId: string, tabId: string) {
    const surfaces = this.host.mainSurfaces()
    const panes = surfaces?.ownsWorkspace(worktreeId) ? surfaces.panesOfTab(tabId) : []
    return panes.length > 0 ? panes : null
  }

  private async applyMainRename(command: WindowLayoutCommand): Promise<void> {
    const reply = await this.host.applyLayoutCommand(command)
    if (!reply.ok) {
      // A pane a concurrent close took is a stale handle, as today's rename of it is.
      throw new Error(
        reply.code === 'tab_not_found' || reply.code === 'pane_not_found'
          ? 'terminal_handle_stale'
          : reply.code
      )
    }
  }

  /** A manual name outranks later agent titles, which win by timestamp, so it is the freshest. */
  private stampManualTitle(pty: RuntimePtyWorktreeRecord, title: string | null): void {
    pty.title = title
    const observedAtEpochMs = Date.now()
    pty.titleUpdatedAt = observedAtEpochMs
    pty.titleObservedAtEpochMs = title ? observedAtEpochMs : null
    this.host.touchPtyTabs(pty.ptyId)
  }

  /** `terminal.rename` of a terminal main owns: names its tab in main's layout. */
  async renameTerminal(
    handle: string,
    title: string | null
  ): Promise<RuntimeTerminalRename | null> {
    const pane = this.mainOwnedPaneOfHandle(handle)
    if (!pane) {
      return null
    }
    // As today's rename: the name is stored trimmed, a blank one resets it, the answer is as asked.
    const written = title?.trim() || null
    if (pane.pty) {
      this.stampManualTitle(pane.pty, written)
    }
    await this.applyMainRename({
      type: 'renameTab',
      workspace: pane.worktreeId,
      tabId: pane.tabId,
      kind: 'custom',
      title: written
    })
    // The handle names this terminal even in a split, whose panes take no name from their tab.
    if (pane.pty?.manualTitle !== undefined) {
      pane.pty.manualTitle = written
    }
    return { handle, tabId: pane.tabId, title }
  }

  /** `terminal.setPaneTitle` of a pane main owns: names that pane in main's layout. */
  async setPaneTitle(
    handle: string,
    title: string | null
  ): Promise<RuntimeTerminalSetPaneTitle | null> {
    const pane = this.mainOwnedPaneOfHandle(handle)
    if (!pane) {
      return null
    }
    const normalizedTitle = title?.trim() || null
    await this.applyMainRename({
      type: 'renamePane',
      workspace: pane.worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      title: normalizedTitle
    })
    return { handle, tabId: pane.tabId, leafId: pane.leafId, title: normalizedTitle }
  }

  /** A phone's tab props for a tab main owns: any kind's color and pin, a terminal tab's view mode
   *  and name, and a chat tab's name. False when main holds no such tab; viewMode on a non-terminal
   *  tab is refused with invalid_params. */
  async setTabProps(
    worktreeId: string,
    tabId: string,
    props: {
      color?: string | null
      isPinned?: boolean
      viewMode?: 'terminal' | 'chat'
      customTitle?: string | null
    }
  ): Promise<boolean> {
    const surfaces = this.host.mainSurfaces()
    const ownedTab = surfaces?.ownedTabOf(worktreeId, tabId) ?? null
    if (!surfaces || !ownedTab) {
      return false
    }
    if (ownedTab.kind === 'agent-session') {
      const pinRefusal = botHomeChatPinRefusal(
        this.host.homeSessionId(worktreeId),
        ownedTab.entityId,
        props.isPinned
      )
      if (pinRefusal) {
        throw Object.assign(new Error(pinRefusal), { code: 'capability_unsupported' })
      }
    }
    const tabProps = {
      ...(props.color !== undefined ? { color: props.color } : {}),
      ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
      ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {})
    }
    if (Object.keys(tabProps).length > 0) {
      await this.applyMainRename({
        type: 'setTabProps',
        workspace: worktreeId,
        tabId: ownedTab.id,
        ...tabProps
      })
    }
    if (props.customTitle !== undefined) {
      if (ownedTab.kind === 'terminal') {
        // Why by tab: a sleeping or starting pane has no handle for terminal.rename to name (#29975).
        const title = props.customTitle?.trim() || null
        for (const { ptyId } of surfaces.panesOfTab(ownedTab.entityId)) {
          const pty = ptyId ? this.host.getPty(ptyId) : undefined
          if (pty) {
            this.stampManualTitle(pty, title)
          }
        }
        await this.applyMainRename({
          type: 'renameTab',
          workspace: worktreeId,
          tabId: ownedTab.id,
          kind: 'custom',
          title
        })
      } else if (ownedTab.kind === 'agent-session') {
        await renameStructuredSessionConversation(ownedTab.entityId, props.customTitle, () =>
          this.host.ensureChatHost()
        )
      }
    }
    return true
  }

  /** Saves on its tab which pane or chat an automation run started, so every window knows its thread. */
  async markAutomationRunTab(run: {
    workspaceId: string
    terminalPaneKey?: string | null
    chatSessionId?: string | null
  }): Promise<void> {
    const pane = parsePaneKey(run.terminalPaneKey ?? '')
    const automationRunPane = run.chatSessionId ?? pane?.leafId
    const rowId = run.chatSessionId
      ? structuredAgentSessionHostTabId(run.chatSessionId)
      : pane?.tabId
    const tab = rowId && this.host.mainSurfaces()?.ownedTabOf(run.workspaceId, rowId)
    if (tab && automationRunPane) {
      await this.host.applyLayoutCommand({
        type: 'setTabProps',
        workspace: run.workspaceId,
        tabId: tab.id,
        automationRunPane
      })
    }
  }

  /** Rename only client-declared changed panes; resent maps may predate host names. Return remaining edits. */
  async namePanes(
    worktreeId: string,
    tabId: string,
    edit: PaneLayoutEdit
  ): Promise<PaneLayoutEdit> {
    if (!this.mainOwnedTabPanes(worktreeId, tabId)) {
      return edit
    }
    const { titlesByLeafId, renamedLeafIds, ...geometry } = edit
    const renamed = new Set(renamedLeafIds)
    const tab = this.host
      .getSession(worktreeId)
      ?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    const titles = titlesByLeafId
      ? paneTitlesForDesktopWindow({ root: edit.root, titlesByLeafId, tab })
      : []
    for (const { leafId, title } of titles.filter((entry) => renamed.has(entry.leafId))) {
      await this.applyMainRename({
        type: 'renamePane',
        workspace: worktreeId,
        tabId,
        leafId,
        title
      })
    }
    return geometry
  }
}
