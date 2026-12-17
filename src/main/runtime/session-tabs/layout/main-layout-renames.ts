// COMPAT(session-tabs-clients): translates session.tabs renames and tab props into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Main-owned terminal names/props use layout commands for every view; null/false retains legacy routing for other workspaces.
import type { RuntimeHeadlessTerminalTabTitles as PersistHeadlessTerminalTitleMethods } from '../publication/headless-terminal-tab-titles'
import { OrcaRuntimeWithMainLayoutAgentLaunchTabs } from './main-layout-agent-launch-tabs'
import type {
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { paneTitlesForDesktopWindow } from '../publication/desktop-pane-title-forwarding'
import { botHomeChatPinRefusal, botHomeSessionId } from '../chat/bot-home-snapshot'
import { renameStructuredSessionConversation } from '../chat/structured-session-tab-rename'
import { agentSessionRowId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RuntimeTabGroupSet } from '../../../../shared/rpc-contract/workspace-layout/workspace-layout-tab-group-params'
import { tabFolderName } from '../../../../shared/workspace-layout/tab-groups/tab-folders'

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

export abstract class OrcaRuntimeWithMainLayoutRenames extends OrcaRuntimeWithMainLayoutAgentLaunchTabs {
  protected abstract persistHeadlessTerminalTitle(
    ...args: Parameters<PersistHeadlessTerminalTitleMethods['persistHeadlessTerminalTitle']>
  ): ReturnType<PersistHeadlessTerminalTitleMethods['persistHeadlessTerminalTitle']>

  protected abstract resolveMobileSessionHostTabId(
    ...args: Parameters<PersistHeadlessTerminalTitleMethods['resolveMobileSessionHostTabId']>
  ): ReturnType<PersistHeadlessTerminalTitleMethods['resolveMobileSessionHostTabId']>

  /** The pane a handle names in main's layout: its live terminal's pane, else the graph's. */
  private mainOwnedPaneOfHandle(handle: string): MainOwnedPane | null {
    const surfaces = startedMainTerminalSurfaces(this)
    if (!surfaces) {
      return null
    }
    // The graph takes main's latest panes first, so a handle names what main holds now.
    surfaces.republish()
    const pty = this.getLivePtyForHandle(handle)?.pty ?? null
    // getLiveLeafForHandle checks the graph is ready first, so a reload fails as today's rename.
    const pane = pty ? surfaces.findPaneForPty(pty.ptyId) : this.getLiveLeafForHandle(handle).leaf
    return pane &&
      surfaces.ownsWorkspace(pane.worktreeId) &&
      surfaces.panesOfTab(pane.tabId).some((entry) => entry.leafId === pane.leafId)
      ? { worktreeId: pane.worktreeId, tabId: pane.tabId, leafId: pane.leafId, pty }
      : null
  }

  /** The tab's panes when main's layout holds it as a terminal tab of an owned workspace. */
  private mainOwnedTabPanes(worktreeId: string, tabId: string) {
    const surfaces = startedMainTerminalSurfaces(this)
    const panes = surfaces?.ownsWorkspace(worktreeId) ? surfaces.panesOfTab(tabId) : []
    return panes.length > 0 ? panes : null
  }

  private async applyMainRename(command: WindowLayoutCommand): Promise<void> {
    const reply = await this.applyLayoutCommand(command)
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
    this.touchMobileSessionSnapshotsForPty(pty.ptyId)
  }

  /** `terminal.rename` of a terminal main owns: names its tab in main's layout. */
  protected async renameTerminalInMainLayout(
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
    return { handle, tabId: pane.tabId, title }
  }

  /** `layout.setTabGroup`: a tab main owns into the folder named `group` of its tab group, made
   *  when that group has none; null takes it out. */
  async setTabGroup(
    target: { terminal: string } | { sessionId: string },
    group: string | null
  ): Promise<RuntimeTabGroupSet> {
    let located: { worktreeId: string; tabId: string } | null
    if ('terminal' in target) {
      const pane = this.mainOwnedPaneOfHandle(target.terminal)
      const tab = pane
        ? startedMainTerminalSurfaces(this)?.ownedTabOf(pane.worktreeId, pane.tabId)
        : null
      located = pane && tab ? { worktreeId: pane.worktreeId, tabId: tab.id } : null
    } else {
      located = this.ownedChatTab(target.sessionId)
    }
    if (!located) {
      // Codes the CLI receives as they are: a handle that names no tab is stale, as for a rename.
      throw new Error('terminal' in target ? 'terminal_handle_stale' : 'selector_not_found')
    }
    await this.applyMainRename({
      type: 'setTabFolder',
      workspace: located.worktreeId,
      tabIds: [located.tabId],
      folder: group === null ? null : { name: group }
    })
    return { ...located, group: group === null ? null : tabFolderName(group) }
  }

  /** The tab main owns for a chat session, and its workspace; null when main holds none. */
  ownedChatTab(sessionId: string): { worktreeId: string; tabId: string } | null {
    const surfaces = startedMainTerminalSurfaces(this)
    const rowId = agentSessionRowId(sessionId)
    for (const worktreeId of surfaces?.ownedWorkspaces() ?? []) {
      const tab = surfaces?.ownedTabOf(worktreeId, rowId)
      if (tab) {
        return { worktreeId, tabId: tab.id }
      }
    }
    return null
  }

  /** `terminal.setPaneTitle` of a pane main owns: names that pane in main's layout. */
  protected async setPaneTitleInMainLayout(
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
  protected async setMainTabProps(
    worktreeId: string,
    tabId: string,
    props: {
      color?: string | null
      isPinned?: boolean
      viewMode?: 'terminal' | 'chat'
      customTitle?: string | null
    }
  ): Promise<boolean> {
    const surfaces = startedMainTerminalSurfaces(this)
    const ownedTab = surfaces?.ownedTabOf(worktreeId, tabId) ?? null
    if (!surfaces || !ownedTab) {
      return false
    }
    if (ownedTab.kind === 'agent-session') {
      const pinRefusal = botHomeChatPinRefusal(
        botHomeSessionId(this.store, worktreeId),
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
          const pty = ptyId ? this.ptysById.get(ptyId) : undefined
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
          this.ensureStructuredAgentSessionHost()
        )
      }
    }
    return true
  }

  /** Rename only client-declared changed panes; resent maps may predate host names. Return remaining edits. */
  protected async nameMainPanes(
    worktreeId: string,
    tabId: string,
    edit: PaneLayoutEdit
  ): Promise<PaneLayoutEdit> {
    if (!this.mainOwnedTabPanes(worktreeId, tabId)) {
      return edit
    }
    const { titlesByLeafId, renamedLeafIds, ...geometry } = edit
    const renamed = new Set(renamedLeafIds)
    const tab = this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree[worktreeId]?.find(
      (candidate) => candidate.id === tabId
    )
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
