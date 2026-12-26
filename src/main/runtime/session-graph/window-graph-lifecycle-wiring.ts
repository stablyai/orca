import type { DesktopSessionFocusRuntime } from './desktop-session-focus-runtime'
import type { WindowGraphDeps } from './window-graph-contract'
import type {
  WindowGraphLifecycleHost,
  WindowGraphTabLists,
  WindowGraphTerminals
} from './window-graph-lifecycle-host'
import { windowStatusReplicaPool } from './window-status-replica-pool'
import { saveWindowlessTerminals } from './windowless-terminal-handoff'

/** What a window's graph takes from the other parts as it comes, reloads and goes. */
export function windowGraphLifecycleHost(
  deps: WindowGraphDeps,
  focus: Pick<DesktopSessionFocusRuntime, 'notify' | 'afterChange'>
): WindowGraphLifecycleHost {
  const { mainSurfaces, window, host, records, sessions, mail } = deps
  return {
    authority: window.graphAuthority,
    terminals: graphTerminals(deps),
    tabLists: graphTabLists(deps),
    statusReplicas: () => windowStatusReplicaPool(host.key),
    startedSurfaces: () => mainSurfaces.started,
    saveWindowlessTerminals: () =>
      saveWindowlessTerminals({
        getStore: () => host.store,
        ptys: records.ptysById,
        tabIdOf: (pty) => records.paneOfPty(pty).tabId,
        sessionHostOf: (worktreeId) => sessions.sessionHostIdOf(worktreeId)
      }),
    graphReady: (wasReady) => mail.windowGraphReady(wasReady),
    reloadCancelled: (...outcome) => mail.windowReloadCancelled(...outcome),
    focus
  }
}

function graphTerminals({
  window,
  records,
  output
}: Pick<WindowGraphDeps, 'window' | 'records' | 'output'>): WindowGraphTerminals {
  return {
    identity: records.terminalIdentity,
    adoptPreAllocatedHandle: (leaf) => records.terminalHandles.adoptPreAllocated(leaf),
    reconcileIncarnationHandles: () => records.terminalHandles.reconcileIncarnations(),
    invalidateIncarnationHandle: (ptyId) =>
      records.terminalHandleRetirement.retireIncarnation(ptyId),
    rememberDetachedLeaves: () => records.rememberDetachedPreAllocatedLeaves(),
    refreshWritable: () => refreshWritableFlags(records, window.graphStatus === 'ready'),
    clearLeafIndex: () => records.clearLeafIndex(),
    clearIncarnationHandles: () => records.terminalHandleRetirement.clearIncarnations(),
    rejectRendererWaiters: () =>
      records.terminalWaiters.rejectRendererBound('terminal_handle_stale'),
    setSideEffectConsumerAvailable: (available) =>
      output.terminalSideEffects.setConsumerAvailable(available)
  }
}

function refreshWritableFlags(
  { leavesByPtyId }: Pick<WindowGraphDeps['records'], 'leavesByPtyId'>,
  graphReady: boolean
): void {
  for (const group of leavesByPtyId.values()) {
    for (const leaf of group) {
      leaf.writable = graphReady && leaf.connected && leaf.ptyId !== null
    }
  }
}

function graphTabLists({ tabs }: Pick<WindowGraphDeps, 'tabs'>): WindowGraphTabLists {
  return {
    inventory: tabs.sessionTabsInventoryPublication,
    snapshots: tabs.mobileSessionTabsByWorktree,
    acceptedRendererSnapshots: tabs.acceptedWindowSnapshots,
    titles: {
      capture: () => tabs.sessionTitles.capture(),
      republishChanges: (...changes) => tabs.sessionTitles.republishChanges(...changes)
    },
    republish: (worktreeId) => tabs.republishMobileSessionTabsSnapshot(worktreeId),
    scheduleChanged: (worktreeId) => tabs.sessionTabsPublication.schedule(worktreeId),
    releaseSenderHistoryIfUnobserved: () => tabs.agentSenderFrames.releaseHistoryIfUnobserved()
  }
}
