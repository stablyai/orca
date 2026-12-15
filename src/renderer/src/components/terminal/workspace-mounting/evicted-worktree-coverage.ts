import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { useAppStore } from '../../../store/index'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { clearPreservedParkedWatcherEviction } from '../../terminal-pane/parking/output-watchers/parked-watcher-eviction-preservation'
import {
  applyBackgroundMountTabRestriction,
  BackgroundMountTabOwners,
  revealActivationDeferredTabs
} from './background-terminal-worktree-mount'
import { MountedTerminalWorktrees } from './split-group-mount'
import { isUnboundRestoredTerminalTab } from './unbound-restored-terminal-tab'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

type AppStoreState = ReturnType<typeof useAppStore.getState>

type CoverageSnapshot = {
  evictedVer: number
  parking: boolean
  sshParking: boolean
  pairedEnvs: ReadonlySet<string>
  providerRev: number
  restrictionsVer: number
  tabs: TerminalParkingFoundation['tabsByWorktree']
  layouts: AppStoreState['terminalLayoutsByTabId']
  ptys: AppStoreState['ptyIdsByTabId']
  relayPtys: AppStoreState['lastKnownRelayPtyIdByTabId']
  sleeping: AppStoreState['sleepingAgentSessionsByPaneKey']
}

export type EvictedWorktreeCoverageTracker = {
  evicted: Set<string>
  evictedVersion: number
  tabIdsByWorktree: Map<string, Set<string>>
  tabOwnerByTabId: Map<string, string>
  lastPruneCatalog: ReadonlySet<string> | null
  lastPruneMembershipRevision: number
  lastPruneRestrictionsVersion: number
  lastCoverage: CoverageSnapshot | null
}

export function createEvictedWorktreeCoverageTracker(): EvictedWorktreeCoverageTracker {
  return {
    evicted: new Set(),
    evictedVersion: 0,
    tabIdsByWorktree: new Map(),
    tabOwnerByTabId: new Map(),
    lastPruneCatalog: null,
    lastPruneMembershipRevision: -1,
    lastPruneRestrictionsVersion: -1,
    lastCoverage: null
  }
}

function clearWorktreeTabIndex(tracker: EvictedWorktreeCoverageTracker, worktreeId: string): void {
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

function syncWorktreeTabIndex(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string,
  tabs: readonly Pick<TerminalTab, 'id'>[]
): void {
  clearWorktreeTabIndex(tracker, worktreeId)
  const next = new Set<string>()
  for (const tab of tabs) {
    next.add(tab.id)
    tracker.tabOwnerByTabId.set(tab.id, worktreeId)
  }
  tracker.tabIdsByWorktree.set(worktreeId, next)
}

export function recordEvictedWorktreeForCoverage(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string,
  tabs: readonly Pick<TerminalTab, 'id'>[]
): void {
  if (!tracker.evicted.has(worktreeId)) {
    tracker.evicted.add(worktreeId)
    tracker.evictedVersion += 1
  }
  syncWorktreeTabIndex(tracker, worktreeId, tabs)
}

export function forgetEvictedWorktreeForCoverage(
  tracker: EvictedWorktreeCoverageTracker,
  worktreeId: string
): void {
  if (tracker.evicted.delete(worktreeId)) {
    tracker.evictedVersion += 1
  }
  clearWorktreeTabIndex(tracker, worktreeId)
}

function visitAddressedRecordKeys(
  next: Readonly<Record<string, unknown>> | undefined,
  before: Readonly<Record<string, unknown>> | undefined,
  onKey: (key: string) => void
): boolean {
  if (next === before) {
    return true
  }
  const changes = next && before ? readRecordChanges(next, before) : null
  if (changes?.kind !== 'addressed') {
    return false
  }
  for (const key of changes.keys) {
    onKey(key)
  }
  return true
}

function collectDirtyEvictedWorktrees(
  controller: TerminalParkingFoundation,
  tracker: EvictedWorktreeCoverageTracker,
  storeState: AppStoreState,
  prev: CoverageSnapshot,
  trackedRestrictions: BackgroundMountTabOwners | null,
  restrictionsVer: number
): Iterable<string> | null {
  const dirty = new Set<string>()
  const addEvicted = (id: string | undefined): void => {
    if (id !== undefined && tracker.evicted.has(id)) {
      dirty.add(id)
    }
  }
  if (restrictionsVer !== prev.restrictionsVer || restrictionsVer === -1) {
    const delta = trackedRestrictions?.readChangedWorktreeIdsSince(prev.restrictionsVer)
    if (!delta) {
      return tracker.evicted
    }
    for (const id of delta) {
      addEvicted(id)
    }
  }
  const addTabOwner = (tabId: string): void => addEvicted(tracker.tabOwnerByTabId.get(tabId))
  const addressed =
    visitAddressedRecordKeys(controller.tabsByWorktree, prev.tabs, addEvicted) &&
    visitAddressedRecordKeys(storeState.terminalLayoutsByTabId, prev.layouts, addTabOwner) &&
    visitAddressedRecordKeys(storeState.ptyIdsByTabId, prev.ptys, addTabOwner) &&
    visitAddressedRecordKeys(storeState.lastKnownRelayPtyIdByTabId, prev.relayPtys, addTabOwner) &&
    visitAddressedRecordKeys(
      storeState.sleepingAgentSessionsByPaneKey,
      prev.sleeping,
      (paneKey) => {
        addEvicted(storeState.sleepingAgentSessionsByPaneKey[paneKey]?.worktreeId)
        addEvicted(prev.sleeping[paneKey]?.worktreeId)
        for (let c = paneKey.indexOf(':'); c !== -1; c = paneKey.indexOf(':', c + 1)) {
          addTabOwner(paneKey.slice(0, c))
        }
      }
    )
  return !addressed ? tracker.evicted : dirty.size > 0 ? dirty : null
}

function reconcileOneEvictedWorktree(
  id: string,
  controller: TerminalParkingFoundation,
  tracker: EvictedWorktreeCoverageTracker,
  storeState: AppStoreState
): void {
  const mounted = controller.mountedWorktreeIdsRef.current
  const restrictions = controller.backgroundMountTabIdsByWorktreeRef.current
  const deferred = controller.activationDeferredMountTabIdsByWorktreeRef.current
  const worktreeTabs = controller.tabsByWorktree[id] ?? []
  syncWorktreeTabIndex(tracker, id, worktreeTabs)
  if (worktreeTabs.length === 0) {
    return
  }
  const isUncovered = (tab: TerminalTab): boolean =>
    !isUnboundRestoredTerminalTab(tab, storeState) &&
    (!controller.terminalParkingEnabled || !canWatcherCoverParkedTerminalTab(id, tab))

  if (!mounted.has(id)) {
    if (worktreeTabs.some(isUncovered)) {
      mounted.add(id)
      forgetEvictedWorktreeForCoverage(tracker, id)
      clearPreservedParkedWatcherEviction(id)
    }
    return
  }
  // Partially remounted workspace: widen allowed tabs for excluded live siblings that lost coverage, leaving unbound saved tabs deferred.
  const restriction = restrictions.get(id)
  if (!restriction) {
    forgetEvictedWorktreeForCoverage(tracker, id)
    clearPreservedParkedWatcherEviction(id)
    return
  }
  const uncoveredTabIds: string[] = []
  let hasExcludedLiveSibling = false
  for (const tab of worktreeTabs) {
    if (restriction.has(tab.id) || isUnboundRestoredTerminalTab(tab, storeState)) {
      continue
    }
    if (isUncovered(tab)) {
      uncoveredTabIds.push(tab.id)
    } else {
      hasExcludedLiveSibling = true
    }
  }
  if (uncoveredTabIds.length > 0) {
    applyBackgroundMountTabRestriction(restrictions, mounted, id, uncoveredTabIds)
    if (deferred.has(id)) {
      revealActivationDeferredTabs({
        restrictions,
        deferredMountTabIdsByWorktree: deferred,
        worktreeId: id,
        allTabIds: worktreeTabs.map((tab) => tab.id),
        immediateTabIds: new Set(uncoveredTabIds)
      })
    }
    const nextRestriction = restrictions.get(id)
    if (nextRestriction && worktreeTabs.every((tab) => nextRestriction.has(tab.id))) {
      restrictions.delete(id)
      deferred.delete(id)
    }
  }
  if (!hasExcludedLiveSibling) {
    forgetEvictedWorktreeForCoverage(tracker, id)
  }
}

/** Re-admit evicted workspaces (or widen partial remount allowlists) whenever live tabs lose watcher coverage. */
export function reconcileEvictedMountedWorktreeCoverage(
  controller: TerminalParkingFoundation,
  tracker: EvictedWorktreeCoverageTracker,
  storeState: AppStoreState,
  membershipRevision: number
): void {
  if (tracker.evicted.size === 0) {
    tracker.lastCoverage = null
    return
  }
  const mounted = controller.mountedWorktreeIdsRef.current
  const restrictions = controller.backgroundMountTabIdsByWorktreeRef.current
  const trackedRestrictions = restrictions instanceof BackgroundMountTabOwners ? restrictions : null
  const restrictionsVer = trackedRestrictions ? trackedRestrictions.version : -1

  if (
    tracker.lastPruneCatalog !== controller.workspaceSurfaceIdSet ||
    tracker.lastPruneMembershipRevision !== membershipRevision ||
    tracker.lastPruneRestrictionsVersion !== restrictionsVer ||
    restrictionsVer === -1
  ) {
    for (const id of tracker.evicted) {
      if (!controller.workspaceSurfaceIdSet.has(id)) {
        forgetEvictedWorktreeForCoverage(tracker, id)
        clearPreservedParkedWatcherEviction(id)
      } else if (mounted.has(id)) {
        clearPreservedParkedWatcherEviction(id)
        if (!restrictions.has(id)) {
          forgetEvictedWorktreeForCoverage(tracker, id)
        }
      }
    }
    tracker.lastPruneCatalog = controller.workspaceSurfaceIdSet
    tracker.lastPruneMembershipRevision = membershipRevision
    tracker.lastPruneRestrictionsVersion = restrictionsVer
    if (tracker.evicted.size === 0) {
      tracker.lastCoverage = null
      return
    }
  }

  const prev = tracker.lastCoverage
  const globalChanged =
    prev === null ||
    prev.evictedVer !== tracker.evictedVersion ||
    prev.parking !== controller.terminalParkingEnabled ||
    prev.sshParking !== controller.terminalSshParkingEnabled ||
    prev.pairedEnvs !== controller.pairedRuntimeParkingEnvironmentIds ||
    prev.providerRev !== controller.terminalProviderSnapshotCapabilityRevision

  const targets = globalChanged
    ? tracker.evicted
    : collectDirtyEvictedWorktrees(
        controller,
        tracker,
        storeState,
        prev,
        trackedRestrictions,
        restrictionsVer
      )
  if (targets !== null) {
    for (const id of targets) {
      reconcileOneEvictedWorktree(id, controller, tracker, storeState)
    }
    tracker.lastPruneMembershipRevision =
      mounted instanceof MountedTerminalWorktrees ? mounted.membershipRevision : mounted.size
    tracker.lastPruneRestrictionsVersion = trackedRestrictions ? trackedRestrictions.version : -1
  }

  tracker.lastCoverage =
    tracker.evicted.size === 0
      ? null
      : {
          evictedVer: tracker.evictedVersion,
          parking: controller.terminalParkingEnabled,
          sshParking: controller.terminalSshParkingEnabled,
          pairedEnvs: controller.pairedRuntimeParkingEnvironmentIds,
          providerRev: controller.terminalProviderSnapshotCapabilityRevision,
          restrictionsVer: trackedRestrictions ? trackedRestrictions.version : -1,
          tabs: controller.tabsByWorktree,
          layouts: storeState.terminalLayoutsByTabId,
          ptys: storeState.ptyIdsByTabId,
          relayPtys: storeState.lastKnownRelayPtyIdByTabId,
          sleeping: storeState.sleepingAgentSessionsByPaneKey
        }
}
