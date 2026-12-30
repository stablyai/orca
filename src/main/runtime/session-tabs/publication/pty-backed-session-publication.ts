import { normalizeMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { normalizeCompatibleAgentTitleForOwner } from '../../../../shared/agent-status/title/agent-title-owner'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { placeTabBeforeSavedSibling } from '../../terminal/launch/awaited-agent-tab-placement'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  buildMaterializedHeadlessParentLayout,
  getHeadlessMobileSessionGroupId
} from '../../terminal/surface/mobile-session-layout-projection'
import {
  appendChatTabOrder,
  mergeMobileSessionSnapshotTabs,
  mergeMobileSessionTabGroups
} from '../../session-lifecycle/projection/mobile-session-tab-merge'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type PtyBackedSessionPublicationHost = {
  isSurfaceAllowed(worktreeId: string, tabId: string, leafId: string, ptyId: string): boolean
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  getDisplayRecord(pty: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord
  getManualTitle(pty: RuntimePtyWorktreeRecord): string | null | undefined
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  notifyTabsChanged(worktreeId: string): void
}

type PanePublishOptions = {
  tabId: string
  leafId: string
  title: string | null
  activate: boolean
  selectIfNoActiveTab?: boolean
  startupCwd?: string
  viewMode?: 'terminal' | 'chat'
  split?: { splitFromLeafId: string; direction: 'horizontal' | 'vertical'; equalize?: boolean }
  notify?: boolean
}

export class PtyBackedSessionPublication {
  constructor(private readonly host: PtyBackedSessionPublicationHost) {}

  /** Adds or replaces a terminal's pane in the synced mobile session. */
  publish(worktreeId: string, pty: RuntimePtyWorktreeRecord, args: PanePublishOptions): void {
    if (!this.host.isSurfaceAllowed(worktreeId, args.tabId, args.leafId, pty.ptyId)) {
      return
    }
    const existing = this.host.getSnapshot(worktreeId)
    const title = this.resolveTitle(pty, args.title)
    const existingPane = findPane(existing, args.tabId, (pane) => pane.leafId === args.leafId)
    const pane = this.buildPane({ existing, existingPane, pty, title, args })
    const tabs = placePane(existing?.tabs ?? [], pane, Boolean(args.split))
    const next = this.buildSnapshot({
      worktreeId,
      existing,
      pane,
      tabs,
      selectIfNoActiveTab: args.selectIfNoActiveTab !== false
    })
    if (!existingPane && !args.split) {
      placeTabBeforeSavedSibling(
        next.tabGroups,
        this.host.getWorkspaceSession(worktreeId)?.tabGroups?.[worktreeId],
        args.tabId
      )
    }
    if (pane.isActive) {
      activateTabInItsGroup(next, args.tabId)
    }
    this.host.storeSnapshot(worktreeId, normalizeMobileSessionTabSelection(next))
    if (args.notify !== false) {
      this.host.notifyTabsChanged(worktreeId)
    }
  }

  /** Pi-compatible titles follow the agent that was launched or runs in the foreground. */
  private resolveTitle(pty: RuntimePtyWorktreeRecord, title: string | null): string {
    return normalizeCompatibleAgentTitleForOwner(
      title ?? getLatestPtyTitle(this.host.getDisplayRecord(pty)) ?? 'Terminal',
      pty.launchAgent ?? pty.foregroundAgent,
      { ownerIsLaunch: Boolean(pty.launchAgent) }
    )
  }

  private buildPane({
    existing,
    existingPane,
    pty,
    title,
    args
  }: {
    existing: RuntimeMobileSessionTabsSnapshot | undefined
    existingPane: RuntimeMobileSessionTerminalTab | undefined
    pty: RuntimePtyWorktreeRecord
    title: string
    args: PanePublishOptions
  }): RuntimeMobileSessionTerminalTab {
    const { tabId, leafId, split } = args
    // Splits inherit parent layout from a sibling surface, not this new leaf's empty surface.
    const splitFrom =
      split && findPane(existing, tabId, (pane) => pane.leafId === split.splitFromLeafId)
    const parentLayout = buildMaterializedHeadlessParentLayout(
      leafId,
      pty.ptyId,
      splitFrom?.parentLayout ?? existingPane?.parentLayout,
      split
    )
    // Rescue/split publication must preserve explicit tab mode before renderer graph catch-up.
    const viewMode =
      args.viewMode ??
      existingPane?.viewMode ??
      findPane(existing, tabId, (pane) => pane.viewMode !== undefined)?.viewMode
    // Republished tabs retain manual names, null included; new split leaves inherit them.
    const rowCustomTitle = (
      existingPane ?? findPane(existing, tabId, (pane) => pane.customTitle !== undefined)
    )?.customTitle
    // A restart has no earlier row, so the name comes from the saved tab.
    const customTitle =
      rowCustomTitle !== undefined ? rowCustomTitle : this.host.getManualTitle(pty) || undefined
    return {
      type: 'terminal',
      id: `${tabId}::${leafId}`,
      parentTabId: tabId,
      leafId,
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      title,
      ...(customTitle !== undefined ? { customTitle } : {}),
      ...(pty.launchAgent ? { launchAgent: pty.launchAgent } : {}),
      ...(args.startupCwd ? { startupCwd: args.startupCwd } : {}),
      ...(viewMode ? { viewMode } : {}),
      parentLayout,
      isActive: args.activate || (args.selectIfNoActiveTab !== false && !hasActiveTab(existing))
    }
  }

  private buildSnapshot({
    worktreeId,
    existing,
    pane,
    tabs,
    selectIfNoActiveTab
  }: {
    worktreeId: string
    existing: RuntimeMobileSessionTabsSnapshot | undefined
    pane: RuntimeMobileSessionTerminalTab
    tabs: RuntimeMobileSessionSnapshotTab[]
    selectIfNoActiveTab: boolean
  }): RuntimeMobileSessionTabsSnapshot {
    const activeTab =
      (pane.isActive ? pane : tabs.find((tab) => tab.id === existing?.activeTabId)) ??
      tabs.find((tab) => tab.isActive) ??
      (selectIfNoActiveTab ? tabs[0] : null) ??
      null
    return {
      worktree: worktreeId,
      publicationEpoch:
        existing?.publicationEpoch ?? `headless:pty-backed:${Date.now().toString(36)}`,
      snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
      activeGroupId: existing?.activeGroupId ?? getHeadlessMobileSessionGroupId(worktreeId),
      activeTabId: pane.isActive ? pane.id : (existing?.activeTabId ?? activeTab?.id ?? null),
      activeTabType: activeTab?.type ?? null,
      tabGroups: appendChatTabOrder(
        mergeMobileSessionTabGroups(
          worktreeId,
          existing?.tabGroups ?? [],
          tabs,
          activeTab?.type === 'terminal' ? activeTab : null,
          this.host.getWorkspaceSession(worktreeId)?.tabGroups?.[worktreeId]
        ),
        existing?.tabGroups ?? [],
        tabs
      ),
      ...(existing?.tabGroupLayout ? { tabGroupLayout: existing.tabGroupLayout } : {}),
      tabs
    }
  }
}

function findPane(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  matches: (pane: RuntimeMobileSessionTerminalTab) => boolean
): RuntimeMobileSessionTerminalTab | undefined {
  return snapshot?.tabs.find(
    (tab): tab is RuntimeMobileSessionTerminalTab =>
      tab.type === 'terminal' && tab.parentTabId === tabId && matches(tab)
  )
}

function hasActiveTab(snapshot: RuntimeMobileSessionTabsSnapshot | undefined): boolean {
  return (
    snapshot?.activeTabId != null ||
    Boolean(snapshot?.tabGroups?.find((group) => group.id === snapshot.activeGroupId)?.activeTabId)
  )
}

/** Moves the pane to the end. An earlier row with the same id, or the same tab and PTY, stays and wins. */
function placePane(
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  pane: RuntimeMobileSessionTerminalTab,
  isSplit: boolean
): RuntimeMobileSessionSnapshotTab[] {
  const isPaneOfSameTab = (
    tab: RuntimeMobileSessionSnapshotTab
  ): tab is RuntimeMobileSessionTerminalTab =>
    tab.type === 'terminal' && tab.parentTabId === pane.parentTabId
  const others = tabs.filter((tab) => !(isPaneOfSameTab(tab) && tab.leafId === pane.leafId))
  return mergeMobileSessionSnapshotTabs(
    others.map((tab) => ({
      ...tab,
      // Update every sibling's parentLayout; clients pick one sibling to render, so stale trees can reverse split direction.
      ...(isSplit && isPaneOfSameTab(tab) ? { parentLayout: pane.parentLayout } : {}),
      isActive: pane.isActive ? false : tab.isActive
    })),
    [pane]
  )
}

function activateTabInItsGroup(snapshot: RuntimeMobileSessionTabsSnapshot, tabId: string): void {
  const group = snapshot.tabGroups?.find((candidate) => candidate.tabOrder.includes(tabId))
  if (group) {
    group.activeTabId = tabId
    snapshot.activeGroupId = group.id
  }
}
