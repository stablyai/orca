import type { SavedHeadlessTabs } from './saved-headless-tabs'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import { windowOwns } from '../person/person-workspace-target'
import { savedPickLags, withLivePickHistory } from './saved-active-session-tab'
import { hasServeOrSshOwnedBinding } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import {
  resolveMobileSessionActiveTab,
  selectMobileSessionTab
} from './mobile-session-tab-selection'
import { isHeadlessPublication } from '../restoration/mobile-session-publication-epoch'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'

type HeadlessTerminalActivationHost = {
  /** Whether a desktop window's graph is live, which then decides its own active tab. */
  hasReadyWindow(): boolean
  hasAuthoritativeWindow(): boolean
  getSnapshots(): MobileSessionSnapshotsByWorktree
  getSession(worktreeId: string): WorkspaceSessionState | null | undefined
  publish(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
}

/** Whether main itself runs this row: no window lists it, or its terminal is a serve or SSH host's. */
export function isHeadlessTerminalRow(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab
): boolean {
  return isHeadlessPublication(snapshot.publicationEpoch) || hasServeOrSshOwnedBinding(tab)
}

/** Makes a tab the active one of a workspace no window shows, and remembers it across restarts. */
export class HeadlessTerminalActivation {
  constructor(
    private readonly host: HeadlessTerminalActivationHost,
    private readonly savedTabs: SavedHeadlessTabs
  ) {}

  appliesTo(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    return !this.windowSelects(snapshot) && isHeadlessTerminalRow(snapshot, tab)
  }

  private windowSelects(snapshot: RuntimeMobileSessionTabsSnapshot): boolean {
    return snapshot.publicationEpoch.includes(':headless-merge:') || this.host.hasReadyWindow()
  }

  /** Saves and publishes a chat, editor or browser pick no window will, unless a newer one stands. */
  pick(worktreeId: string, tabId: string, ticket: number): void {
    const snapshots = this.host.getSnapshots()
    const snapshot = snapshots.get(worktreeId)
    const tab = snapshot?.tabs.find((candidate) => candidate.id === tabId)
    if (
      !snapshot ||
      !tab ||
      !snapshots.hostPicks.stands(worktreeId, ticket, snapshot.activeTabId, tabId) ||
      (windowOwns(worktreeId) && this.windowSelects(snapshot))
    ) {
      return
    }
    const next = withLivePickHistory(
      snapshot,
      selectMobileSessionTab({ ...snapshot, snapshotVersion: snapshot.snapshotVersion + 1 }, tab)
    )
    this.savedTabs.setActiveTab(worktreeId, tab, next, 'pick')
    snapshots.hostPicks.credit(ticket, () => this.host.publish(worktreeId, next))
  }

  activate(worktreeId: string, activeTab: RuntimeMobileSessionTerminalTab, ticket: number): void {
    const snapshots = this.host.getSnapshots()
    // Read after the caller's waits: tabs may have opened, closed or been shown meanwhile.
    const snapshot = snapshots.get(worktreeId)
    if (
      !snapshot?.tabs.some((candidate) => candidate.id === activeTab.id) ||
      !snapshots.hostPicks.stands(worktreeId, ticket, snapshot.activeTabId, activeTab.id)
    ) {
      return
    }
    const tabs = snapshot.tabs.map((candidate) => ({
      ...candidate,
      isActive: candidate.id === activeTab.id
    }))
    const tabGroups = buildHeadlessMobileSessionTabGroups(
      worktreeId,
      tabs,
      activeTab,
      snapshot.tabGroups
    )
    const selected = selectMobileSessionTab(
      {
        ...snapshot,
        publicationEpoch: `headless:${Date.now().toString(36)}`,
        snapshotVersion: snapshot.snapshotVersion + 1,
        tabGroups,
        tabs
      },
      activeTab
    )
    const nextSnapshot = withLivePickHistory(snapshot, selected)
    this.savedTabs.setActiveTab(worktreeId, activeTab, nextSnapshot, 'pick')
    snapshots.hostPicks.credit(ticket, () => this.host.publish(worktreeId, nextSnapshot))
  }

  /** A layout close leaves a headless group's saved pick empty or behind; save the one clients got. */
  async saveCloseSuccessors(queued: Promise<void>, worktreeIds: readonly string[]): Promise<void> {
    await queued
    for (const worktreeId of worktreeIds) {
      const snapshot = this.host.getSnapshots().get(worktreeId)
      const successor = snapshot && resolveMobileSessionActiveTab(snapshot, snapshot.tabs)
      const session = this.host.getSession(worktreeId)
      const windowSaves = windowOwns(worktreeId) && this.host.hasAuthoritativeWindow()
      if (
        !windowSaves &&
        session &&
        successor &&
        savedPickLags(session, worktreeId, snapshot, successor)
      ) {
        this.savedTabs.setActiveTab(worktreeId, successor, snapshot)
      }
    }
  }
}
