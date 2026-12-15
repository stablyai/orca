import { useAppStore } from '../../../store/index'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isEvictionExemptTerminalTab } from '../../terminal-pane/parking/retention/terminal-eviction-exempt-tabs'
import {
  getTerminalPaneSplitMountLeaseTabIds,
  hasAnyTerminalPaneSplitMountLeaseForWorktree
} from '../../terminal-pane/layout/split/terminal-pane-split-request-routing'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import {
  clearPreservedParkedWatcherEviction,
  preserveParkedWatcherOnEviction
} from '../../terminal-pane/parking/output-watchers/parked-watcher-eviction-preservation'
import { hasRegisteredRuntimeTerminalTab } from '../../../runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { getClientHostedBrowserRows } from '../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { layoutHoldsOnlyOverlayViews } from '../workbench/released-layout-eligibility'
import { getUnparkedEditorSlotPresenceRevision } from '../workbench/unparked-editor-slot-presence'
import { MountedTerminalWorktrees } from './split-group-mount'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

// Keep recently visited worktrees mounted beyond hot-retain; evict older cold-parked shells in LRU order.
const MOUNTED_WORKTREE_LRU_LIMIT = 8

type MountedWorktreeRecency = {
  seq: number
  touched: Map<string, number>
  evicted: Set<string>
  lastCoverageInputs: readonly unknown[] | null
  lastEvictionInputs: readonly unknown[] | null
}

const recencyByMountSet = new WeakMap<ReadonlySet<string>, MountedWorktreeRecency>()
const parkedVerdictsByWorktree = new Map<string, Map<symbol, ReadonlySet<string>>>()
let parkedVerdictRevision = 0

function inputsEqual(prev: readonly unknown[] | null, next: readonly unknown[]): boolean {
  if (!prev || prev.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (prev[index] !== next[index]) {
      return false
    }
  }
  return true
}

/** Publishes an overlay layer's final per-tab parking verdict (including pins and leases) so LRU eviction never unmounts an unparked tab. */
export function reportTerminalOverlayParkedVerdict(
  worktreeId: string,
  parkedTabIds: ReadonlySet<string>
): () => void {
  const token = Symbol(worktreeId)
  let layers = parkedVerdictsByWorktree.get(worktreeId)
  if (!layers) {
    layers = new Map()
    parkedVerdictsByWorktree.set(worktreeId, layers)
  }
  layers.set(token, parkedTabIds)
  parkedVerdictRevision += 1
  return () => {
    const current = parkedVerdictsByWorktree.get(worktreeId)
    if (!current) {
      return
    }
    current.delete(token)
    if (current.size === 0) {
      parkedVerdictsByWorktree.delete(worktreeId)
    }
    parkedVerdictRevision += 1
  }
}

function allWorktreeTabsParkedInOverlay(
  worktreeId: string,
  worktreeTabs: readonly Pick<TerminalTab, 'id'>[]
): boolean {
  if (worktreeTabs.length === 0) {
    return true
  }
  const layers = parkedVerdictsByWorktree.get(worktreeId)
  if (!layers || layers.size === 0) {
    return false
  }
  for (const parkedTabIds of layers.values()) {
    for (const tab of worktreeTabs) {
      if (!parkedTabIds.has(tab.id)) {
        return false
      }
    }
  }
  return true
}

function getMountedWorktreeRecency(mountSet: ReadonlySet<string>): MountedWorktreeRecency {
  let recency = recencyByMountSet.get(mountSet)
  if (!recency) {
    recency = {
      seq: 0,
      touched: new Map(),
      evicted: new Set(),
      lastCoverageInputs: null,
      lastEvictionInputs: null
    }
    recencyByMountSet.set(mountSet, recency)
  }
  return recency
}

export function touchMountedWorktreeRecency(
  mountSet: ReadonlySet<string>,
  worktreeId: string
): void {
  const recency = getMountedWorktreeRecency(mountSet)
  recency.touched.set(worktreeId, ++recency.seq)
  recency.evicted.delete(worktreeId)
  clearPreservedParkedWatcherEviction(worktreeId)
}

export function forgetMountedWorktreeRecency(
  mountSet: ReadonlySet<string>,
  worktreeId: string
): void {
  const recency = recencyByMountSet.get(mountSet)
  recency?.touched.delete(worktreeId)
  recency?.evicted.delete(worktreeId)
  clearPreservedParkedWatcherEviction(worktreeId)
}

function getMembershipRevision(mountSet: ReadonlySet<string>): number {
  return mountSet instanceof MountedTerminalWorktrees ? mountSet.membershipRevision : mountSet.size
}

/** Re-admit previously evicted live workspaces whenever watcher coverage drops (e.g. terminalSshViewParking turned off). */
function reconcileEvictedMountedWorktreeCoverage(
  controller: TerminalParkingFoundation,
  recency: MountedWorktreeRecency,
  storeState: ReturnType<typeof useAppStore.getState>
): void {
  if (recency.evicted.size === 0) {
    recency.lastCoverageInputs = null
    return
  }
  const mountedWorktreeIds = controller.mountedWorktreeIdsRef.current
  for (const id of Array.from(recency.evicted)) {
    if (!controller.workspaceSurfaceIdSet.has(id) || mountedWorktreeIds.has(id)) {
      recency.evicted.delete(id)
      clearPreservedParkedWatcherEviction(id)
    }
  }
  if (recency.evicted.size === 0) {
    recency.lastCoverageInputs = null
    return
  }
  const coverageInputs = [
    recency.evicted.size,
    controller.terminalParkingEnabled,
    controller.terminalSshParkingEnabled,
    controller.pairedRuntimeParkingEnvironmentIds,
    controller.terminalProviderSnapshotCapabilityRevision,
    controller.tabsByWorktree,
    storeState.terminalLayoutsByTabId,
    storeState.ptyIdsByTabId,
    storeState.lastKnownRelayPtyIdByTabId,
    storeState.sleepingAgentSessionsByPaneKey
  ]
  if (inputsEqual(recency.lastCoverageInputs, coverageInputs)) {
    return
  }
  for (const id of Array.from(recency.evicted)) {
    const worktreeTabs = controller.tabsByWorktree[id] ?? []
    if (
      worktreeTabs.length > 0 &&
      (!controller.terminalParkingEnabled ||
        worktreeTabs.some((tab) => !canWatcherCoverParkedTerminalTab(id, tab)))
    ) {
      mountedWorktreeIds.add(id)
      recency.evicted.delete(id)
      clearPreservedParkedWatcherEviction(id)
    }
  }
  coverageInputs[0] = recency.evicted.size
  recency.lastCoverageInputs = coverageInputs
}

export function reconcileMountedWorktreeLruEviction(
  controller: TerminalParkingFoundation,
  startupHeldWorktreeId: string | null
): void {
  const mountedWorktreeIds = controller.mountedWorktreeIdsRef.current
  const recency = getMountedWorktreeRecency(mountedWorktreeIds)
  const storeState = useAppStore.getState()
  reconcileEvictedMountedWorktreeCoverage(controller, recency, storeState)
  if (
    !controller.terminalParkingEnabled ||
    mountedWorktreeIds.size <= MOUNTED_WORKTREE_LRU_LIMIT ||
    controller.effectiveParkedTerminalWorktreeIds.size === 0
  ) {
    recency.lastEvictionInputs = null
    return
  }
  const evictionInputs = [
    getMembershipRevision(mountedWorktreeIds),
    mountedWorktreeIds.size,
    controller.renderedActiveWorktreeId,
    startupHeldWorktreeId,
    controller.effectiveParkedTerminalWorktreeIds,
    controller.forceParkedTerminalWorktreeIds,
    controller.backgroundMountRevision,
    controller.measurableBackgroundWorktreeIdsRef.current.size,
    controller.prewarmLeasesRef.current.size,
    controller.activityTerminalPortals,
    controller.tabsByWorktree,
    controller.groupsByWorktree,
    controller.pendingStartupByTabId,
    controller.evictionExemptTerminalTabIds,
    controller.terminalSshParkingEnabled,
    controller.pairedRuntimeParkingEnvironmentIds,
    controller.terminalProviderSnapshotCapabilityRevision,
    parkedVerdictRevision,
    getUnparkedEditorSlotPresenceRevision(),
    getTerminalPaneSplitMountLeaseTabIds(),
    storeState.browserTabsByWorktree,
    storeState.unifiedTabsByWorktree,
    storeState.openFiles,
    storeState.terminalLayoutsByTabId,
    storeState.ptyIdsByTabId,
    storeState.lastKnownRelayPtyIdByTabId,
    storeState.sleepingAgentSessionsByPaneKey
  ]
  if (inputsEqual(recency.lastEvictionInputs, evictionInputs)) {
    return
  }
  const activityPortalWorktreeIds = new Set(
    controller.activityTerminalPortals.map((portal) => portal.worktreeId)
  )
  const evictable: { id: string; touchedSeq: number }[] = []
  for (const id of mountedWorktreeIds) {
    // Check cheap worktree-level protections before touching per-tab parking or exemption checks.
    if (
      id === controller.renderedActiveWorktreeId ||
      id === startupHeldWorktreeId ||
      !controller.effectiveParkedTerminalWorktreeIds.has(id) ||
      controller.forceParkedTerminalWorktreeIds.has(id) ||
      controller.measurableBackgroundWorktreeIdsRef.current.has(id) ||
      controller.prewarmLeasesRef.current.has(id) ||
      activityPortalWorktreeIds.has(id) ||
      hasAnyTerminalPaneSplitMountLeaseForWorktree(id) ||
      (storeState.browserTabsByWorktree[id]?.length ?? 0) > 0 ||
      getClientHostedBrowserRows(id).length > 0 ||
      !layoutHoldsOnlyOverlayViews(id, controller.groupsByWorktree[id] ?? [])
    ) {
      continue
    }
    const worktreeTabs = controller.tabsByWorktree[id] ?? []
    if (
      !allWorktreeTabsParkedInOverlay(id, worktreeTabs) ||
      worktreeTabs.some(
        (tab) =>
          controller.pendingStartupByTabId[tab.id] !== undefined ||
          controller.evictionExemptTerminalTabIds.has(tab.id) ||
          hasRegisteredRuntimeTerminalTab(tab.id, id) ||
          isEvictionExemptTerminalTab(tab, id) ||
          !canWatcherCoverParkedTerminalTab(id, tab)
      )
    ) {
      continue
    }
    evictable.push({ id, touchedSeq: recency.touched.get(id) ?? 0 })
  }
  if (evictable.length > 0) {
    evictable.sort((a, b) => a.touchedSeq - b.touchedSeq)
    let excess = mountedWorktreeIds.size - MOUNTED_WORKTREE_LRU_LIMIT
    for (const candidate of evictable) {
      if (excess <= 0) {
        break
      }
      preserveParkedWatcherOnEviction(candidate.id)
      mountedWorktreeIds.delete(candidate.id)
      controller.backgroundMountTabIdsByWorktreeRef.current.delete(candidate.id)
      controller.activationDeferredMountTabIdsByWorktreeRef.current.delete(candidate.id)
      recency.touched.delete(candidate.id)
      recency.evicted.add(candidate.id)
      excess -= 1
    }
    evictionInputs[0] = getMembershipRevision(mountedWorktreeIds)
    evictionInputs[1] = mountedWorktreeIds.size
  }
  recency.lastEvictionInputs = evictionInputs
}
