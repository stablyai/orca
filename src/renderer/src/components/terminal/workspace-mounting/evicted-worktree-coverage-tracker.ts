import type { useAppStore } from '../../../store/index'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { subscribeAddressedTerminalParkingInputs } from '../../terminal-pane/parking/terminal-parking-input-events'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

export type AppStoreState = ReturnType<typeof useAppStore.getState>

export type CoverageSnapshot = {
  parking: boolean
  sshParking: boolean
  pairedEnvs: ReadonlySet<string>
  restrictionsVer: number
  tabs: TerminalParkingFoundation['tabsByWorktree']
  layouts: AppStoreState['terminalLayoutsByTabId']
  ptys: AppStoreState['ptyIdsByTabId']
  relayPtys: AppStoreState['lastKnownRelayPtyIdByTabId']
  sleeping: AppStoreState['sleepingAgentSessionsByPaneKey']
}

export type EvictedWorktreeCoverageTracker = {
  mounted: boolean
  evicted: Set<string>
  pendingRecheckIds: Set<string>
  tabsRefByWorktree: Map<string, readonly TerminalTab[] | undefined>
  tabIdsByWorktree: Map<string, Set<string>>
  tabOwnerByTabId: Map<string, string>
  lastPruneCatalog: ReadonlySet<string> | null
  lastPruneMembershipRevision: number
  lastPruneRestrictionsVersion: number
  lastCoverage: CoverageSnapshot | null
}

// Active only while at least one tracker holds evicted workspaces so empty trackers retain no global reference.
const activeTrackers = new Set<EvictedWorktreeCoverageTracker>()
let unsubscribeParkingInputs: (() => void) | null = null

export function syncActiveTrackerSubscription(tracker: EvictedWorktreeCoverageTracker): void {
  if (tracker.mounted && tracker.evicted.size > 0) {
    activeTrackers.add(tracker)
    if (!unsubscribeParkingInputs) {
      unsubscribeParkingInputs = subscribeAddressedTerminalParkingInputs((worktreeId) => {
        for (const active of activeTrackers) {
          if (active.evicted.has(worktreeId)) {
            active.pendingRecheckIds.add(worktreeId)
          }
        }
      })
    }
    return
  }
  activeTrackers.delete(tracker)
  if (activeTrackers.size === 0 && unsubscribeParkingInputs) {
    unsubscribeParkingInputs()
    unsubscribeParkingInputs = null
  }
}

export function createEvictedWorktreeCoverageTracker(): EvictedWorktreeCoverageTracker {
  return {
    mounted: false,
    evicted: new Set(),
    pendingRecheckIds: new Set(),
    tabsRefByWorktree: new Map(),
    tabIdsByWorktree: new Map(),
    tabOwnerByTabId: new Map(),
    lastPruneCatalog: null,
    lastPruneMembershipRevision: -1,
    lastPruneRestrictionsVersion: -1,
    lastCoverage: null
  }
}

export function disposeEvictedWorktreeCoverageTracker(
  tracker: EvictedWorktreeCoverageTracker
): void {
  tracker.mounted = false
  tracker.evicted.clear()
  tracker.pendingRecheckIds.clear()
  tracker.tabsRefByWorktree.clear()
  tracker.tabIdsByWorktree.clear()
  tracker.tabOwnerByTabId.clear()
  tracker.lastPruneCatalog = null
  tracker.lastCoverage = null
  syncActiveTrackerSubscription(tracker)
}

function clearWorktreeTabIndex(tracker: EvictedWorktreeCoverageTracker, worktreeId: string): void {
  tracker.tabsRefByWorktree.delete(worktreeId)
  const previous = tracker.tabIdsByWorktree.get(worktreeId)
  if (!previous) {
    return
  }
  for (const tabId of previous) {
    if (tracker.tabOwnerByTabId.get(tabId) === worktreeId) {
      tracker.tabOwnerByTabId.delete(tabId)
    }
  }
  tracker.tabIdsByWorktree.delete(worktreeId)
}

export function syncWorktreeTabIndexIfChanged(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string,
  tabs: readonly TerminalTab[] | undefined
): void {
  if (
    tracker.tabsRefByWorktree.get(worktreeId) === tabs &&
    tracker.tabIdsByWorktree.has(worktreeId)
  ) {
    return
  }
  clearWorktreeTabIndex(tracker, worktreeId)
  tracker.tabsRefByWorktree.set(worktreeId, tabs)
  const next = new Set<string>()
  for (const tab of tabs ?? []) {
    next.add(tab.id)
    tracker.tabOwnerByTabId.set(tab.id, worktreeId)
  }
  tracker.tabIdsByWorktree.set(worktreeId, next)
}

export function recordEvictedWorktreeForCoverage(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string,
  tabs: readonly TerminalTab[] | undefined
): void {
  if (!tracker.evicted.has(worktreeId)) {
    tracker.evicted.add(worktreeId)
    tracker.pendingRecheckIds.add(worktreeId)
  }
  syncWorktreeTabIndexIfChanged(tracker, worktreeId, tabs)
  syncActiveTrackerSubscription(tracker)
}

export function forgetEvictedWorktreeForCoverage(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string
): void {
  tracker.evicted.delete(worktreeId)
  tracker.pendingRecheckIds.delete(worktreeId)
  clearWorktreeTabIndex(tracker, worktreeId)
  syncActiveTrackerSubscription(tracker)
}
