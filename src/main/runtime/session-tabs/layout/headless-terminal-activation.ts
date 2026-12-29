import type { SavedHeadlessTabs } from './saved-headless-tabs'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { hasServeOrSshOwnedBinding } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import { selectMobileSessionTab } from './mobile-session-tab-selection'
import { isHeadlessPublication } from '../restoration/mobile-session-publication-epoch'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'

type HeadlessTerminalActivationHost = {
  /** Whether a desktop window's graph is live, which then decides its own active tab. */
  hasReadyWindow(): boolean
  publish(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
}

/** Whether main itself runs this row: no window lists it, or its terminal is a serve or SSH host's. */
export function isHeadlessTerminalRow(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab
): boolean {
  return isHeadlessPublication(snapshot.publicationEpoch) || hasServeOrSshOwnedBinding(tab)
}

/** Makes a terminal the active tab of a workspace no window shows, and remembers it across restarts. */
export class HeadlessTerminalActivation {
  constructor(
    private readonly host: HeadlessTerminalActivationHost,
    private readonly savedTabs: SavedHeadlessTabs
  ) {}

  appliesTo(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    if (snapshot.publicationEpoch.includes(':headless-merge:')) {
      return false
    }
    if (this.host.hasReadyWindow()) {
      return false
    }
    return isHeadlessTerminalRow(snapshot, tab)
  }

  activate(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    activeTab: RuntimeMobileSessionTerminalTab
  ): void {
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
    const nextSnapshot = selectMobileSessionTab(
      {
        ...snapshot,
        activeGroupId:
          tabGroups.find((group) => group.tabOrder.includes(activeTab.parentTabId))?.id ??
          snapshot.activeGroupId,
        publicationEpoch: `headless:${Date.now().toString(36)}`,
        snapshotVersion: snapshot.snapshotVersion + 1,
        activeTabId: activeTab.id,
        activeTabType: 'terminal',
        tabGroups,
        tabs
      },
      activeTab
    )
    this.savedTabs.setActiveTerminal(worktreeId, activeTab, nextSnapshot)
    this.host.publish(worktreeId, nextSnapshot)
  }
}
