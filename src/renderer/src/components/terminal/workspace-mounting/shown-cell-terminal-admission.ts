import type { useAppStore } from '../../../store/index'
import {
  applyBackgroundMountTabRestriction,
  canDeferColdActivationTabsForHost,
  planColdActivationTabDeferral,
  revealActivationDeferredTabs
} from './background-terminal-worktree-mount'
import { hasRegisteredRuntimeTerminalTab } from '../../../runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { isParkRestorableTerminalPty } from '../../terminal-pane/parking/retention/terminal-hidden-view-parking'
import { canWatcherCoverParkedTerminalTab } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { terminalProviderAllowsParking } from '../provider-snapshots/terminal-provider-snapshot-capability'
import { isUnboundRestoredTerminalTab } from './unbound-restored-terminal-tab'
import { collectImmediateActivationTerminalTabIds } from './terminal-cold-activation'
import { gridCellHost } from '@/lib/workspace/grid-view/grid-view-core-store'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'

type StoreState = ReturnType<typeof useAppStore.getState>

/** A workspace's host as its sidebar row has it: the row's own, else its repo's. */
function workspaceRowHost(state: StoreState, workspaceId: string): string | null {
  const workspace = state.getKnownWorktreeById(workspaceId)
  const repo = workspace ? state.repos.find((candidate) => candidate.id === workspace.repoId) : null
  return workspace?.hostId ?? (repo ? getRepoExecutionHostId(repo) : null)
}

/**
 * A grid cell shown beside the active workspace: when it first mounts, its hidden tabs are deferred by
 * the same rules as the active workspace's (unbound restored tabs always; watcher-covered ones where the
 * host can park), so a restored grid does not mount every tab at once. Its visible tabs are admitted on
 * every pass; the deferred ones drain when it becomes the active workspace.
 */
export function admitShownCellTerminals(args: {
  worktreeId: string
  storeState: StoreState
  /** Terminal tabs, split groups and remembered active tab, per workspace. */
  terminalTabsOf: Readonly<Record<string, readonly TerminalTab[] | undefined>>
  splitGroupsOf: Readonly<Record<string, readonly Pick<TabGroup, 'activeTabId'>[] | undefined>>
  rememberedTabOf: Readonly<Record<string, string | null | undefined>>
  activityTerminalPortals: readonly Pick<ActivityTerminalPortalTarget, 'worktreeId' | 'tabId'>[]
  pendingStartupByTabId: Readonly<Record<string, unknown>>
  pairedRuntimeParkingEnvironmentIds: ReadonlySet<string> | undefined
  parkingEnabled: boolean
  mountedWorktreeIds: Set<string>
  restrictions: Map<string, ReadonlySet<string>>
  deferredMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
}): void {
  const { worktreeId: id, storeState, pairedRuntimeParkingEnvironmentIds } = args
  const tabs = args.terminalTabsOf[id] ?? []
  const unifiedTabs: readonly Pick<Tab, 'id' | 'contentType' | 'entityId'>[] =
    storeState.unifiedTabsByWorktree[id] ?? []
  // A cell is not the active workspace: its visible tabs come from its split groups alone.
  const activeTabId = null
  const activeTabType = 'terminal'
  const immediateTabIds = collectImmediateActivationTerminalTabIds({
    worktreeId: id,
    worktreeTabs: tabs,
    worktreeGroups: args.splitGroupsOf[id] ?? [],
    unifiedTabs,
    activeTabId,
    rememberedActiveTabId: args.rememberedTabOf[id],
    activeTabType,
    activityTerminalPortals: args.activityTerminalPortals,
    pendingStartupByTabId: args.pendingStartupByTabId
  })
  const allTabIds = tabs.map((tab) => tab.id)
  const hostCanPark =
    args.parkingEnabled &&
    canDeferColdActivationTabsForHost({
      executionHostId: gridCellHost(id) ?? workspaceRowHost(storeState, id),
      pairedRuntimeParkingEnvironmentIds
    })
  const isPtyParkable = (ptyId: string): boolean =>
    isRemoteRuntimePtyId(ptyId)
      ? isParkRestorableTerminalPty(ptyId, id, { pairedRuntimeParkingEnvironmentIds })
      : terminalProviderAllowsParking(ptyId)
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const isTabDeferrable = (tabId: string): boolean => {
    const tab = tabById.get(tabId)
    return (
      tab !== undefined &&
      (isUnboundRestoredTerminalTab(tab, storeState) ||
        (hostCanPark && canWatcherCoverParkedTerminalTab(id, tab, isPtyParkable)))
    )
  }
  if (args.mountedWorktreeIds.has(id)) {
    if (!args.deferredMountTabIdsByWorktree.has(id)) {
      // A targeted background mount (one requested tab) restricts without an activation deferral; the
      // cell's visible tabs join it. An unrestricted mount is left as it is.
      applyBackgroundMountTabRestriction(args.restrictions, args.mountedWorktreeIds, id, [
        ...immediateTabIds
      ])
      return
    }
    // As for the active workspace: a hidden tab that may no longer wait (parking turned off, a host
    // that can't park) is admitted now; unbound restored tabs keep waiting until shown.
    revealActivationDeferredTabs({
      restrictions: args.restrictions,
      deferredMountTabIdsByWorktree: args.deferredMountTabIdsByWorktree,
      worktreeId: id,
      allTabIds,
      immediateTabIds: new Set([
        ...immediateTabIds,
        ...allTabIds.filter((tabId) => !isTabDeferrable(tabId))
      ])
    })
    return
  }
  planColdActivationTabDeferral({
    restrictions: args.restrictions,
    deferredMountTabIdsByWorktree: args.deferredMountTabIdsByWorktree,
    worktreeId: id,
    allTabIds,
    isTabLive: (tabId, worktreeId) => hasRegisteredRuntimeTerminalTab(tabId, worktreeId),
    isTabDeferrable,
    immediateTabIds
  })
  args.mountedWorktreeIds.add(id)
}
