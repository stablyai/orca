import { terminalViewMountTabIds } from '../workspace-mounting/terminal-provider-probe-holds'
import { MountedTerminalWorktrees } from '@/store/terminals/mounting/split-group-mount'
import { useEffect, useRef } from 'react'
import { useTerminalStartupActivation } from '../workspace-mounting/use-terminal-startup-activation'
import { useTerminalParkingWorkspaceChanges } from '../../terminal-pane/parking/use-terminal-parking-workspace-changes'
import {
  syncParkedTerminalTabWatchersForWorkspaces,
  type ParkedTerminalTabWatcherSyncEntry
} from '../../terminal-pane/parking/output-watchers/terminal-parked-tab-watchers'
import {
  disposeAllParkedTerminalWatchers,
  pruneParkedTerminalWatchers,
  terminalWatcherLiveWorkspaceIds
} from '../../terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { clearPreservedParkedWatcherEviction } from '@/store/terminals/parking/parked-watcher-eviction-preservation'

import type { TerminalColdActivationController } from '../workspace-mounting/terminal-cold-activation'
import { addWorkspacesWithChangedWatcherInputs } from './changed-watcher-workspaces'
import {
  entryWithoutParkedTabs,
  mountedWorkspaceWatcherEntry,
  unmountedWorkspaceWatcherEntry
} from './parked-watcher-entry'
import type { TerminalWatcherInputSnapshot } from './terminal-watcher-input-snapshot'
import { registerMountedWorktreeEvictionCoverage } from '../workspace-mounting/mounted-worktree-lru-eviction'

export function useTerminalWatcherEffects(controller: TerminalColdActivationController): void {
  const {
    activationDeferredMountTabIdsByWorktreeRef,
    activeTabId,
    activeTabIdByWorktree,
    activeView,
    activityTerminalPortals,
    anyMountedWorktreeHasLayout,
    backgroundMountRevision,
    backgroundMountTabIdsByWorktreeRef,
    probeHoldsByWorktreeRef,
    effectiveParkedTerminalWorktreeIds,
    evictionExemptTerminalTabIds,
    getEffectiveLayoutForWorktree,
    groupsByWorktree,
    measurableBackgroundWorktreeIdsRef,
    mountedWorktreeIdsRef,
    mountedWorktreeMembershipRevision,
    pairedRuntimeParkingEnvironmentIds,
    pendingStartupByTabId,
    renderedActiveWorktreeId,
    startupTerminalTabHold,
    tabsByWorktree,
    terminalParkingEnabled,
    terminalProviderSnapshotCapabilityRevision,
    terminalSshParkingEnabled,
    terminalTitleSnapshotAuthorityEnabled,
    workspaceSessionReady,
    workspaceSurfaceIdSet,
    workspaceSurfaceIds
  } = controller

  const { revision, takeChangedWorkspaces } =
    useTerminalParkingWorkspaceChanges(workspaceSurfaceIds)
  const previousWatcherInputs = useRef<TerminalWatcherInputSnapshot | null>(null)
  useEffect(() => {
    const previous = previousWatcherInputs.current
    const current: TerminalWatcherInputSnapshot = {
      activeTabId,
      activeView,
      activityTerminalPortals,
      anyMountedWorktreeHasLayout,
      backgroundMountRevision,
      effectiveParkedTerminalWorktreeIds,
      evictionExemptTerminalTabIds,
      renderedActiveWorktreeId,
      startupTerminalTabHold,
      workspaceSurfaceIds
    }
    previousWatcherInputs.current = current
    const dirty = takeChangedWorkspaces()
    if (mountedWorktreeIdsRef.current instanceof MountedTerminalWorktrees) {
      for (const id of mountedWorktreeIdsRef.current.takeCommittedChanges('watcher')) {
        dirty.add(id)
      }
    }
    if (!previous || previous.workspaceSurfaceIds !== workspaceSurfaceIds) {
      const previousIds = new Set(previous?.workspaceSurfaceIds)
      for (const id of workspaceSurfaceIds) {
        if (!previousIds.has(id)) {
          dirty.add(id)
        }
      }
      pruneParkedTerminalWatchers(terminalWatcherLiveWorkspaceIds(workspaceSurfaceIds))
    }
    if (previous) {
      addWorkspacesWithChangedWatcherInputs(dirty, previous, current, mountedWorktreeIdsRef.current)
    }
    if (dirty.size === 0) {
      return
    }
    const syncEntriesByWorktreeId = new Map<string, ParkedTerminalTabWatcherSyncEntry>()
    for (const workspaceId of dirty) {
      clearPreservedParkedWatcherEviction(workspaceId)
      if (!workspaceSurfaceIdSet.has(workspaceId)) {
        continue
      }
      const isMounted = mountedWorktreeIdsRef.current.has(workspaceId)
      if (anyMountedWorktreeHasLayout && isMounted && getEffectiveLayoutForWorktree(workspaceId)) {
        continue
      }
      const tabs = tabsByWorktree[workspaceId] ?? []
      let entry: ParkedTerminalTabWatcherSyncEntry
      if (!isMounted) {
        entry = unmountedWorkspaceWatcherEntry(workspaceId, tabs, activityTerminalPortals)
      } else if (!anyMountedWorktreeHasLayout) {
        entry = mountedWorkspaceWatcherEntry(workspaceId, tabs, current, {
          isMeasurable: measurableBackgroundWorktreeIdsRef.current.has(workspaceId),
          admittedTabIds: terminalViewMountTabIds(
            probeHoldsByWorktreeRef.current,
            backgroundMountTabIdsByWorktreeRef.current,
            workspaceId
          ),
          activationDeferredTabIds:
            activationDeferredMountTabIdsByWorktreeRef.current.get(workspaceId)
        })
      } else {
        // Another workspace has a split layout, this one not yet.
        entry = entryWithoutParkedTabs(tabs)
      }
      syncEntriesByWorktreeId.set(workspaceId, entry)
    }
    syncParkedTerminalTabWatchersForWorkspaces(syncEntriesByWorktreeId)
  }, [
    revision,
    takeChangedWorkspaces,
    activationDeferredMountTabIdsByWorktreeRef,
    activeTabId,
    activeView,
    activityTerminalPortals,
    activeTabIdByWorktree,
    anyMountedWorktreeHasLayout,
    backgroundMountRevision,
    backgroundMountTabIdsByWorktreeRef,
    probeHoldsByWorktreeRef,
    evictionExemptTerminalTabIds,
    getEffectiveLayoutForWorktree,
    groupsByWorktree,
    effectiveParkedTerminalWorktreeIds,
    measurableBackgroundWorktreeIdsRef,
    mountedWorktreeIdsRef,
    mountedWorktreeMembershipRevision,
    pairedRuntimeParkingEnvironmentIds,
    pendingStartupByTabId,
    renderedActiveWorktreeId,
    startupTerminalTabHold,
    tabsByWorktree,
    terminalParkingEnabled,
    terminalProviderSnapshotCapabilityRevision,
    terminalSshParkingEnabled,
    terminalTitleSnapshotAuthorityEnabled,
    workspaceSessionReady,
    workspaceSurfaceIdSet,
    workspaceSurfaceIds
  ])
  useEffect(() => {
    const unregisterCoverage = registerMountedWorktreeEvictionCoverage(
      mountedWorktreeIdsRef.current
    )
    return () => {
      unregisterCoverage()
      disposeAllParkedTerminalWatchers()
    }
  }, [mountedWorktreeIdsRef])

  useTerminalStartupActivation(controller)
}
