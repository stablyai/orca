import { reconcileTerminalProbeHolds } from './terminal-provider-probe-holds'
import { mountVisibleGridViewMembers } from './grid-view-member-mounts'
import { useAppStore } from '../../../store/index'
import {
  canAdmitTerminalTabsForStartup,
  canDeferColdActivationTabsForHost,
  planColdActivationTabDeferral,
  pruneClosedBackgroundMountTabs,
  revealActivationDeferredTabs
} from './background-terminal-worktree-mount'
import {
  holdTerminalTabsForStartup,
  releaseStartupTerminalTabHold
} from './startup-terminal-tab-hold'
import { hasRegisteredRuntimeTerminalTab } from '../../../runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import {
  MountedTerminalWorktrees,
  anyMountedWorktreeHasLayout as computeAnyMountedWorktreeHasLayout
} from './split-group-mount'
import { isParkRestorableTerminalPty } from '../../terminal-pane/parking/retention/terminal-hidden-view-parking'
import '../../terminal-pane/parking/output-watchers/terminal-parked-tab-watchers'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { terminalProviderAllowsParking } from '../provider-snapshots/terminal-provider-snapshot-capability'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'
import {
  isUnboundRestoredTerminalTab,
  shouldDeferHiddenRestoredTab
} from './unbound-restored-terminal-tab'
import {
  forgetMountedWorktreeRecency,
  reconcileMountedWorktreeLruEviction,
  touchMountedWorktreeRecency
} from './mounted-worktree-lru-eviction'

/** Terminal tabs that must mount immediately on workspace activation (visible terminal tabs, portals, or pending startups). */
export function collectImmediateActivationTerminalTabIds(args: {
  worktreeId: string
  worktreeTabs: readonly Pick<TerminalTab, 'id'>[]
  worktreeGroups: readonly Pick<TabGroup, 'activeTabId'>[]
  unifiedTabs: readonly Pick<Tab, 'id' | 'contentType' | 'entityId'>[]
  /** activeTabId and activeTabType are read only for a group-less legacy workspace. */
  activeTabId?: string | null
  rememberedActiveTabId: string | null | undefined
  activeTabType?: string
  activityTerminalPortals: readonly Pick<ActivityTerminalPortalTarget, 'worktreeId' | 'tabId'>[]
  pendingStartupByTabId: Readonly<Record<string, unknown>>
}): Set<string> {
  const immediateTabIds = new Set<string>()
  if (args.worktreeGroups.length > 0) {
    const unifiedTabById = new Map(
      args.unifiedTabs.map((unifiedTab) => [unifiedTab.id, unifiedTab])
    )
    for (const group of args.worktreeGroups) {
      if (!group.activeTabId) {
        continue
      }
      const activeUnifiedTab = unifiedTabById.get(group.activeTabId)
      if (activeUnifiedTab?.contentType === 'terminal') {
        immediateTabIds.add(group.activeTabId)
        immediateTabIds.add(activeUnifiedTab.entityId)
      }
    }
  } else if (args.activeTabType === 'terminal') {
    if (args.activeTabId) {
      immediateTabIds.add(args.activeTabId)
    }
    if (args.rememberedActiveTabId) {
      immediateTabIds.add(args.rememberedActiveTabId)
    }
  }
  for (const portal of args.activityTerminalPortals) {
    if (portal.worktreeId === args.worktreeId) {
      immediateTabIds.add(portal.tabId)
    }
  }
  for (const tab of args.worktreeTabs) {
    if (args.pendingStartupByTabId[tab.id] !== undefined) {
      immediateTabIds.add(tab.id)
    }
  }
  return immediateTabIds
}

export function applyTerminalColdActivation(controller: TerminalParkingFoundation) {
  const {
    activationDeferralPlanRevisionRef,
    activationDeferredMountTabIdsByWorktreeRef,
    activeGroupIdByWorktree,
    activeTabId,
    activeTabIdByWorktree,
    activeWorktreeDeferralHostId,
    activityTerminalPortals,
    backgroundMountTabIdsByWorktreeRef,
    groupsByWorktree,
    hydrationSucceeded,
    lastActivationWorktreeIdRef,
    layoutByWorktree,
    mountedWorktreeIdsRef,
    pairedRuntimeParkingEnvironmentIds,
    pendingStartupByTabId,
    probeHoldsByWorktreeRef,
    renderedActiveWorktreeId,
    startupTerminalTabHoldRef,
    startupWorktreeRefreshCompleted,
    tabsByWorktree,
    terminalParkingEnabled,
    terminalTitleSnapshotAuthorityEnabled,
    workspaceSessionReady,
    workspaceSurfaceIds,
    workspaceSurfaceIdSet
  } = controller
  // Mount hydrated non-terminal surfaces immediately; hold only terminals until startup publishes PTY ownership.
  const startupHeldWorktreeId =
    renderedActiveWorktreeId &&
    !canAdmitTerminalTabsForStartup({
      workspaceSessionReady,
      hydrationSucceeded,
      startupWorktreeRefreshCompleted
    })
      ? renderedActiveWorktreeId
      : null
  releaseStartupTerminalTabHold(
    startupTerminalTabHoldRef,
    backgroundMountTabIdsByWorktreeRef.current,
    mountedWorktreeIdsRef.current,
    startupHeldWorktreeId
  )
  if (renderedActiveWorktreeId && !startupHeldWorktreeId) {
    const worktreeTabs = tabsByWorktree[renderedActiveWorktreeId] ?? []
    const coldActivationDeferralEnabled =
      terminalParkingEnabled && terminalTitleSnapshotAuthorityEnabled
    const storeState = useAppStore.getState()
    const immediateTabIds = collectImmediateActivationTerminalTabIds({
      worktreeId: renderedActiveWorktreeId,
      worktreeTabs,
      worktreeGroups: groupsByWorktree[renderedActiveWorktreeId] ?? [],
      unifiedTabs: storeState.unifiedTabsByWorktree[renderedActiveWorktreeId] ?? [],
      activeTabId,
      rememberedActiveTabId: activeTabIdByWorktree[renderedActiveWorktreeId],
      activeTabType: storeState.activeTabType,
      activityTerminalPortals,
      pendingStartupByTabId
    })
    const holds = probeHoldsByWorktreeRef.current
    const hold = holds.get(renderedActiveWorktreeId)
    if (hold) {
      for (const id of immediateTabIds) {
        hold.tabIds.delete(id)
      }
    }
    const activationHostSupportsDeferral = canDeferColdActivationTabsForHost({
      executionHostId: activeWorktreeDeferralHostId,
      pairedRuntimeParkingEnvironmentIds
    })
    // Unbound saved tabs have no output to watch, so they wait regardless of parking support (#39166).
    const heldUnboundTabIds = new Set(
      worktreeTabs
        .filter(
          (tab) => !immediateTabIds.has(tab.id) && isUnboundRestoredTerminalTab(tab, storeState)
        )
        .map((tab) => tab.id)
    )
    const isColdActivationPtyEligible = (ptyId: string): boolean =>
      isRemoteRuntimePtyId(ptyId)
        ? isParkRestorableTerminalPty(ptyId, renderedActiveWorktreeId, {
            pairedRuntimeParkingEnvironmentIds
          })
        : terminalProviderAllowsParking(ptyId)
    if (lastActivationWorktreeIdRef.current !== renderedActiveWorktreeId) {
      lastActivationWorktreeIdRef.current = renderedActiveWorktreeId
      const waiting = hold?.tabIds ?? new Set<string>()
      const tabById = new Map(worktreeTabs.map((tab) => [tab.id, tab]))
      const installedDeferralPlan = planColdActivationTabDeferral({
        restrictions: backgroundMountTabIdsByWorktreeRef.current,
        deferredMountTabIdsByWorktree: activationDeferredMountTabIdsByWorktreeRef.current,
        worktreeId: renderedActiveWorktreeId,
        allTabIds: worktreeTabs.map((tab) => tab.id),
        isTabLive: (tabId, worktreeId) => hasRegisteredRuntimeTerminalTab(tabId, worktreeId),
        // Why the coverage gate: parked byte watchers own an unmounted tab's bells/titles/completions, so a tab they can't cover must mount immediately.
        isTabDeferrable: (tabId) => {
          if (heldUnboundTabIds.has(tabId)) {
            return true
          }
          const tab = tabById.get(tabId)
          if (tab && shouldDeferHiddenRestoredTab(tab, storeState)) {
            waiting.add(tabId)
          }
          return (
            coldActivationDeferralEnabled &&
            activationHostSupportsDeferral &&
            tab !== undefined &&
            canWatcherCoverParkedTerminalTab(
              renderedActiveWorktreeId,
              tab,
              isColdActivationPtyEligible
            )
          )
        },
        immediateTabIds
      })
      if (waiting.size && !hold) {
        holds.set(renderedActiveWorktreeId, { tabIds: waiting })
      }
      // Installing mutates refs only; advance a revision so the admission effect can drain the plan.
      if (installedDeferralPlan) {
        activationDeferralPlanRevisionRef.current += 1
      }
    } else if (
      (!coldActivationDeferralEnabled || !activationHostSupportsDeferral) &&
      heldUnboundTabIds.size === 0
    ) {
      backgroundMountTabIdsByWorktreeRef.current.delete(renderedActiveWorktreeId)
      activationDeferredMountTabIdsByWorktreeRef.current.delete(renderedActiveWorktreeId)
    } else {
      const parkingDeferralEnabled = coldActivationDeferralEnabled && activationHostSupportsDeferral
      for (const tab of worktreeTabs) {
        if (heldUnboundTabIds.has(tab.id)) {
          continue
        }
        if (
          !parkingDeferralEnabled ||
          !canWatcherCoverParkedTerminalTab(
            renderedActiveWorktreeId,
            tab,
            isColdActivationPtyEligible
          )
        ) {
          immediateTabIds.add(tab.id)
        }
      }
      revealActivationDeferredTabs({
        restrictions: backgroundMountTabIdsByWorktreeRef.current,
        deferredMountTabIdsByWorktree: activationDeferredMountTabIdsByWorktreeRef.current,
        worktreeId: renderedActiveWorktreeId,
        allTabIds: worktreeTabs.map((tab) => tab.id),
        immediateTabIds
      })
    }
    mountedWorktreeIdsRef.current.add(renderedActiveWorktreeId)
    mountVisibleGridViewMembers(controller, storeState, (workspaceId) =>
      collectImmediateActivationTerminalTabIds({
        worktreeId: workspaceId,
        worktreeTabs: tabsByWorktree[workspaceId] ?? [],
        worktreeGroups: groupsByWorktree[workspaceId] ?? [],
        unifiedTabs: storeState.unifiedTabsByWorktree[workspaceId] ?? [],
        rememberedActiveTabId: activeTabIdByWorktree[workspaceId],
        activityTerminalPortals,
        pendingStartupByTabId
      })
    )
    // The active workspace is touched last, so it stays the most recent.
    touchMountedWorktreeRecency(mountedWorktreeIdsRef.current, renderedActiveWorktreeId)
  } else {
    lastActivationWorktreeIdRef.current = null
  }
  pruneClosedBackgroundMountTabs(
    backgroundMountTabIdsByWorktreeRef.current,
    mountedWorktreeIdsRef.current,
    tabsByWorktree,
    activationDeferredMountTabIdsByWorktreeRef.current
  )
  if (startupHeldWorktreeId) {
    holdTerminalTabsForStartup(
      startupTerminalTabHoldRef,
      backgroundMountTabIdsByWorktreeRef.current,
      mountedWorktreeIdsRef.current,
      startupHeldWorktreeId,
      (tabsByWorktree[startupHeldWorktreeId] ?? []).map((tab) => tab.id)
    )
  }
  for (const id of mountedWorktreeIdsRef.current) {
    if (!workspaceSurfaceIdSet.has(id)) {
      mountedWorktreeIdsRef.current.delete(id)
      backgroundMountTabIdsByWorktreeRef.current.delete(id)
      activationDeferredMountTabIdsByWorktreeRef.current.delete(id)
      forgetMountedWorktreeRecency(mountedWorktreeIdsRef.current, id)
    }
  }
  reconcileMountedWorktreeLruEviction(controller, startupHeldWorktreeId)
  reconcileTerminalProbeHolds(controller)
  const anyMountedWorktreeHasLayout = computeAnyMountedWorktreeHasLayout(
    workspaceSurfaceIds,
    mountedWorktreeIdsRef.current,
    layoutByWorktree,
    groupsByWorktree,
    activeGroupIdByWorktree
  )
  const mountedWorktreeMembershipRevision =
    mountedWorktreeIdsRef.current instanceof MountedTerminalWorktrees
      ? mountedWorktreeIdsRef.current.membershipRevision
      : 0
  return {
    anyMountedWorktreeHasLayout,
    activationDeferralPlanRevision: activationDeferralPlanRevisionRef.current,
    mountedWorktreeMembershipRevision,
    startupTerminalTabHold: startupTerminalTabHoldRef.current
  }
}

export type TerminalColdActivationController = TerminalParkingFoundation &
  ReturnType<typeof applyTerminalColdActivation>
