import { isStructuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  normalizeMobileSessionTabSelection,
  preserveLegacyPendingNavigation,
  resolveMobileSessionActiveTab
} from '../layout/mobile-session-tab-selection'
import type { MobileBrowserTabOwnership } from './mobile-browser-tab-ownership'
import { basePublicationEpoch } from './mobile-session-publication-epoch'
import type { RendererRetiredTerminalTabs } from './renderer-retired-terminal-tabs'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import { shouldPreserveServerBrowserSessionTab } from '../../session-lifecycle/projection/server-popup-browser-tabs'
import type { RuntimeBrowserClientPage } from '../../browser/client-pages/runtime-browser-page-registry'
import { sameRuntimeBrowserPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  appendChatTabOrder,
  clearAppendToGroup,
  getMobileSessionSnapshotTabIdentityKeys,
  mergeMobileSessionSnapshotTabs,
  mergeMobileSessionTabGroups
} from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { getHeadlessMobileSessionGroupId } from '../../terminal/surface/mobile-session-layout-projection'
import {
  appendBrowserTabOrder,
  collectBrowserGroupAssignment
} from '../../session-lifecycle/projection/mobile-session-browser-group-projection'

export type HeadlessMobileTabPreservationHost = {
  getClientPage(browserPageId: string): RuntimeBrowserClientPage | undefined
  hasOffscreenBrowserBackend(): boolean
  getBrowserBridge(): Parameters<typeof shouldPreserveServerBrowserSessionTab>[0]['bridge']
  getListedBrowserTabsByPageId(worktreeId: string): ReadonlyMap<string, unknown>
  isTerminalCreatePending(worktreeId: string, tabId: string): boolean
  hasLiveRuntimeOwnedPty(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean
  hasServeOrSshOwnedPty(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean
}

/** Which tabs of a stored snapshot outlive a window publication that does not list them. */
export class HeadlessMobileTabPreservation {
  constructor(
    private readonly browserTabs: MobileBrowserTabOwnership,
    private readonly retiredTabs: RendererRetiredTerminalTabs,
    private readonly host: HeadlessMobileTabPreservationHost
  ) {}

  // Accepted renderer resends must still prune preserved runtime tabs whose live/durable binding or browser page disappeared.
  hasStaleTab(
    existing: RuntimeMobileSessionTabsSnapshot,
    rendererTabIdentityKeys: ReadonlySet<string>
  ): boolean {
    return existing.tabs.some(
      (tab) =>
        !getMobileSessionSnapshotTabIdentityKeys(tab).some((id) =>
          rendererTabIdentityKeys.has(id)
        ) && !this.keeps(existing, tab)
    )
  }

  private collect(
    existing: RuntimeMobileSessionTabsSnapshot,
    incoming?: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionSnapshotTab[] {
    const incomingIds = new Set(
      incoming?.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab)) ?? []
    )
    // Even headless-built bases must drop renderer-durably-closed tabs on first publication after restart (STA-4897).
    const retiredTabIds =
      incoming && isHeadlessBuiltPublication(existing.publicationEpoch)
        ? new Set(this.retiredTabs.list(incoming, existing).map(({ tab }) => tab.id))
        : null
    return existing.tabs.filter((tab) => {
      if (getMobileSessionSnapshotTabIdentityKeys(tab).some((id) => incomingIds.has(id))) {
        return false
      }
      if (
        tab.type === 'terminal' &&
        retiredTabIds?.has(tab.id) &&
        !this.host.hasServeOrSshOwnedPty(existing.worktree, tab)
      ) {
        return false
      }
      return this.keeps(existing, tab)
    })
  }

  keeps(snapshot: RuntimeMobileSessionTabsSnapshot, tab: RuntimeMobileSessionSnapshotTab): boolean {
    if (tab.type === 'agent-session') {
      return true
    }
    if (tab.type === 'browser') {
      const liveClientPage =
        typeof tab.browserPageId === 'string'
          ? this.host.getClientPage(tab.browserPageId)
          : undefined
      if (
        liveClientPage?.workspaceId === snapshot.worktree &&
        tab.placement?.kind === 'client' &&
        sameRuntimeBrowserPlacement(liveClientPage.placement, tab.placement)
      ) {
        return true
      }
      // Viewer-streamed popups, offscreen browsers, and out-of-process engine tabs live outside the renderer.
      return shouldPreserveServerBrowserSessionTab({
        worktreeId: snapshot.worktree,
        tab,
        hasOffscreenBackend: this.host.hasOffscreenBrowserBackend(),
        isHeadlessPublicationBase: isHeadlessBuiltPublication(snapshot.publicationEpoch),
        isHeadlessOwnedBrowserTab: this.browserTabs.isHeadlessOwned(snapshot, tab),
        getListedTabsByPageId: () => this.host.getListedBrowserTabsByPageId(snapshot.worktree),
        bridge: this.host.getBrowserBridge()
      })
    }
    if (tab.type !== 'terminal') {
      return false
    }
    if (this.host.isTerminalCreatePending(snapshot.worktree, tab.parentTabId)) {
      return true
    }
    // Broad terminal preservation applies only to headless-built snapshots; renderer-based merges require live/durable serve/SSH evidence or closed renderer tabs resurrect.
    return (
      isHeadlessBuiltPublication(snapshot.publicationEpoch) ||
      this.host.hasLiveRuntimeOwnedPty(snapshot.worktree, tab) ||
      this.host.hasServeOrSshOwnedPty(snapshot.worktree, tab)
    )
  }

  merge(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): RuntimeMobileSessionTabsSnapshot {
    const snapshot = preserveLegacyPendingNavigation(incoming, existing)
    if (!existing) {
      return normalizeMobileSessionTabSelection(snapshot)
    }
    const preserved = this.collect(existing, snapshot)
    if (preserved.length === 0) {
      return normalizeMobileSessionTabSelection(snapshot)
    }
    // Why: once the window lists a chat it has placed it, so the host order now holds its real place.
    const preservedTabs = clearAppendToGroup(
      preserved,
      () => new Set(incoming.tabGroups?.flatMap((group) => group.tabOrder))
    )
    const tabs = mergeMobileSessionSnapshotTabs(snapshot.tabs, preservedTabs)
    const activeTab =
      snapshot.tabGroups !== undefined
        ? resolveMobileSessionActiveTab(snapshot, tabs)
        : (tabs.find((tab) => tab.id === snapshot.activeTabId) ??
          tabs.find((tab) => tab.isActive) ??
          tabs.find((tab) => tab.id === existing.activeTabId) ??
          tabs[0] ??
          null)
    const browserTabIds = preservedTabs.filter((tab) => tab.type === 'browser').map((tab) => tab.id)
    const tabGroups = appendChatTabOrder(
      appendBrowserTabOrder(
        mergeMobileSessionTabGroups(
          snapshot.worktree,
          snapshot.tabGroups ?? existing?.tabGroups ?? [],
          tabs,
          activeTab?.type === 'terminal' ? activeTab : null,
          existing.tabGroups
        ),
        browserTabIds,
        undefined,
        collectBrowserGroupAssignment(existing?.tabGroups, browserTabIds)
      ),
      existing?.tabGroups,
      preservedTabs
    )
    let activeGroupId =
      snapshot.tabGroups !== undefined
        ? snapshot.activeGroupId
        : (snapshot.activeGroupId ?? existing?.activeGroupId ?? null)
    if (snapshot.tabGroups === undefined && snapshot.activeTabId) {
      const selectedId =
        activeTab?.id === snapshot.activeTabId && activeTab.type === 'terminal'
          ? activeTab.parentTabId
          : snapshot.activeTabId
      const group =
        tabGroups.find((candidate) => candidate.tabOrder.includes(selectedId)) ??
        tabGroups.find((candidate) => candidate.id === activeGroupId)
      if (group) {
        group.activeTabId = selectedId
        if (isStructuredAgentSessionHostTabId(selectedId) && !group.tabOrder.includes(selectedId)) {
          group.tabOrder = [...group.tabOrder, selectedId]
        }
        activeGroupId = group.id
      }
    }
    return normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: basePublicationEpoch(snapshot.publicationEpoch),
      snapshotVersion: Math.max(snapshot.snapshotVersion, existing?.snapshotVersion ?? 0),
      activeGroupId,
      activeTabId: snapshot.activeTabId ?? activeTab?.id ?? null,
      activeTabType: snapshot.activeTabId ? snapshot.activeTabType : (activeTab?.type ?? null),
      tabGroups,
      tabs
    })
  }

  buildSnapshot(
    existing: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot | null {
    const tabs = this.collect(existing)
    if (tabs.length === 0) {
      return null
    }
    const activeTab =
      tabs.find((tab) => tab.id === existing.activeTabId) ??
      tabs.find((tab) => tab.isActive) ??
      tabs[0] ??
      null
    // Retained offscreen pages need headless ownership; terminal-only rebases would loosen terminal liveness checks.
    const rebaseToHeadless =
      !isHeadlessBuiltPublication(existing.publicationEpoch) &&
      tabs.some((tab) => tab.type === 'browser' && tab.placement?.kind !== 'client')
    const publicationBase = rebaseToHeadless
      ? { ...existing, publicationEpoch: `headless-hydrated:${Date.now().toString(36)}` }
      : existing
    return normalizeMobileSessionTabSelection({
      ...existing,
      browserPageInventory: undefined,
      publicationEpoch: basePublicationEpoch(publicationBase.publicationEpoch),
      // Bump version or clients discard same-epoch prune frames.
      snapshotVersion: existing.snapshotVersion + 1,
      activeGroupId: existing.activeGroupId ?? getHeadlessMobileSessionGroupId(existing.worktree),
      activeTabId: existing.activeTabId ?? activeTab?.id ?? null,
      activeTabType: activeTab?.type ?? null,
      tabGroups: appendChatTabOrder(
        mergeMobileSessionTabGroups(
          existing.worktree,
          existing.tabGroups ?? [],
          tabs,
          activeTab?.type === 'terminal' ? activeTab : null
        ),
        existing.tabGroups ?? [],
        tabs
      ),
      tabs
    })
  }
}
