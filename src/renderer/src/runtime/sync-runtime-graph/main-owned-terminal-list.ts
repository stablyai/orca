// Main lists locally owned workspace terminals in layout-owner builds; window reports shown/parked panes. Paired workspaces retain window lists.
import { getParkedTerminalWatcherPaneIdsByPtyId } from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { syncedPaneTitleFields } from '@/store/terminals/tabs/presentation/renderer-owned-pane-title'
import { readLiveRuntimePaneTitles } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '@/store/types'
import type { RuntimeMountedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** True when main, not this window, lists the workspace's terminals. An unclear owner keeps the
 *  window's list: main drops it for a workspace it does own. */
export function mainListsWorkspaceTerminals(
  state: Parameters<typeof runtimeEnvironmentIdForWorkspaceOwner>[0],
  worktreeId: string
): boolean {
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
  return owner.kind === 'resolved' && owner.environmentId === null
}

function addMountedLeaves(
  graph: { mountedLeaves?: RuntimeMountedLeaf[] },
  leaves: readonly RuntimeMountedLeaf[]
): void {
  graph.mountedLeaves = [...(graph.mountedLeaves ?? []), ...leaves]
}

/** The panes a mounted tab shows, by renderer pane id, with the titles the window resolved. */
export function addMountedPanes(
  graph: { mountedLeaves?: RuntimeMountedLeaf[] },
  tabId: string,
  panes: readonly { id: number; leafId: string }[],
  state: Pick<AppState, 'runtimePaneTitlesByTabId'> &
    Partial<Pick<AppState, 'runtimePaneTitleAuthoritativeRevisionByTabId'>>
): void {
  const paneTitles = readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId) ?? {}
  const paneTitleRevs = state.runtimePaneTitleAuthoritativeRevisionByTabId?.[tabId]
  addMountedLeaves(
    graph,
    panes.map((pane) => ({
      tabId,
      leafId: pane.leafId,
      paneRuntimeId: pane.id,
      ...syncedPaneTitleFields(paneTitles, paneTitleRevs, pane.id)
    }))
  )
}

/** The panes of an unmounted tab a parked watcher keeps, numbered as the window's list numbers them. */
export function addParkedPanes(
  graph: { mountedLeaves?: RuntimeMountedLeaf[] },
  tabId: string,
  liveLeaves: readonly [leafId: string, ptyId: string][],
  state: Pick<AppState, 'runtimePaneTitlesByTabId'> &
    Partial<Pick<AppState, 'runtimePaneTitleAuthoritativeRevisionByTabId'>>
): void {
  const parkedPaneIdsByPtyId = getParkedTerminalWatcherPaneIdsByPtyId(tabId)
  const paneTitles = readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId) ?? {}
  const paneTitleRevs = state.runtimePaneTitleAuthoritativeRevisionByTabId?.[tabId]
  addMountedLeaves(
    graph,
    liveLeaves.map(([leafId, ptyId], index) => {
      const parkedPaneId = parkedPaneIdsByPtyId.get(ptyId)
      return {
        tabId,
        leafId,
        paneRuntimeId: parkedPaneId ?? index + 1,
        parked: true,
        ...syncedPaneTitleFields(paneTitles, paneTitleRevs, parkedPaneId)
      }
    })
  )
}
