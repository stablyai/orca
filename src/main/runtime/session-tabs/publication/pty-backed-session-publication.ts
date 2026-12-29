import { normalizeMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { normalizeCompatibleAgentTitleForOwner } from '../../../../shared/agent-status/title/agent-title-owner'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { placeTabBeforeSavedSibling } from '../../terminal/launch/awaited-agent-tab-placement'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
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

export class PtyBackedSessionPublication {
  constructor(private readonly host: PtyBackedSessionPublicationHost) {}

  /**
   * Publishes a PTY-backed terminal tab snapshot to the synced mobile session,
   * normalizing Pi-compatible titles based on launch or foreground ownership.
   */
  publish(
    worktreeId: string,
    pty: RuntimePtyWorktreeRecord,
    args: {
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
  ): void {
    if (!this.host.isSurfaceAllowed(worktreeId, args.tabId, args.leafId, pty.ptyId)) {
      return
    }
    const existing = this.host.getSnapshot(worktreeId)
    const ownerAgent = pty.launchAgent ?? pty.foregroundAgent
    const title = normalizeCompatibleAgentTitleForOwner(
      args.title ?? getLatestPtyTitle(this.host.getDisplayRecord(pty)) ?? 'Terminal',
      ownerAgent,
      { ownerIsLaunch: Boolean(pty.launchAgent) }
    )
    const existingTab = existing?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' &&
        candidate.parentTabId === args.tabId &&
        candidate.leafId === args.leafId
    )
    // Splits inherit parent layout from a sibling surface, not this new leaf's empty surface.
    const baseLayout = args.split
      ? (existing?.tabs.find(
          (candidate): candidate is RuntimeMobileSessionTerminalTab =>
            candidate.type === 'terminal' &&
            candidate.parentTabId === args.tabId &&
            candidate.leafId === args.split!.splitFromLeafId
        )?.parentLayout ?? existingTab?.parentLayout)
      : existingTab?.parentLayout
    const parentLayout = buildMaterializedHeadlessParentLayout(
      args.leafId,
      pty.ptyId,
      baseLayout,
      args.split
    )
    // Rescue/split publication must preserve explicit tab mode before renderer graph catch-up.
    const viewMode =
      args.viewMode ??
      existingTab?.viewMode ??
      existing?.tabs.find(
        (candidate): candidate is RuntimeMobileSessionTerminalTab =>
          candidate.type === 'terminal' &&
          candidate.parentTabId === args.tabId &&
          candidate.viewMode !== undefined
      )?.viewMode
    // Republished tabs retain manual names, null included; new split leaves inherit them.
    const rowCustomTitle = (
      existingTab ??
      existing?.tabs.find(
        (candidate): candidate is RuntimeMobileSessionTerminalTab =>
          candidate.type === 'terminal' &&
          candidate.parentTabId === args.tabId &&
          candidate.customTitle !== undefined
      )
    )?.customTitle
    // A restart has no earlier row, so the name comes from the saved tab.
    const customTitle =
      rowCustomTitle !== undefined ? rowCustomTitle : this.host.getManualTitle(pty) || undefined
    const tab: RuntimeMobileSessionTerminalTab = {
      type: 'terminal',
      id: `${args.tabId}::${args.leafId}`,
      parentTabId: args.tabId,
      leafId: args.leafId,
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      title,
      ...(customTitle !== undefined ? { customTitle } : {}),
      ...(pty.launchAgent ? { launchAgent: pty.launchAgent } : {}),
      ...(args.startupCwd ? { startupCwd: args.startupCwd } : {}),
      ...(viewMode ? { viewMode } : {}),
      parentLayout,
      isActive:
        args.activate ||
        (args.selectIfNoActiveTab !== false &&
          existing?.activeTabId == null &&
          !existing?.tabGroups?.find((group) => group.id === existing.activeGroupId)?.activeTabId)
    }
    const existingTabs = (existing?.tabs ?? []).filter(
      (candidate) =>
        !(
          candidate.type === 'terminal' &&
          candidate.parentTabId === args.tabId &&
          candidate.leafId === args.leafId
        )
    )
    const tabs = mergeMobileSessionSnapshotTabs(
      existingTabs.map((candidate) => ({
        ...candidate,
        // Update every sibling's parentLayout; clients pick one sibling to render, so stale trees can reverse split direction.
        ...(args.split && candidate.type === 'terminal' && candidate.parentTabId === args.tabId
          ? { parentLayout }
          : {}),
        isActive: tab.isActive ? false : candidate.isActive
      })),
      [tab]
    )
    const activeTab =
      (tab.isActive ? tab : tabs.find((candidate) => candidate.id === existing?.activeTabId)) ??
      tabs.find((candidate) => candidate.isActive) ??
      (args.selectIfNoActiveTab !== false ? tabs[0] : null) ??
      null
    const next: RuntimeMobileSessionTabsSnapshot = {
      worktree: worktreeId,
      publicationEpoch:
        existing?.publicationEpoch ?? `headless:pty-backed:${Date.now().toString(36)}`,
      snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
      activeGroupId: existing?.activeGroupId ?? getHeadlessMobileSessionGroupId(worktreeId),
      activeTabId: tab.isActive ? tab.id : (existing?.activeTabId ?? activeTab?.id ?? null),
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
    if (!existingTab && !args.split) {
      placeTabBeforeSavedSibling(
        next.tabGroups,
        this.host.getWorkspaceSession(worktreeId)?.tabGroups?.[worktreeId],
        args.tabId
      )
    }
    if (tab.isActive) {
      const group = next.tabGroups?.find((candidate) => candidate.tabOrder.includes(args.tabId))
      if (group) {
        group.activeTabId = args.tabId
        next.activeGroupId = group.id
      }
    }
    this.host.storeSnapshot(worktreeId, normalizeMobileSessionTabSelection(next))
    if (args.notify !== false) {
      this.host.notifyTabsChanged(worktreeId)
    }
  }
}
