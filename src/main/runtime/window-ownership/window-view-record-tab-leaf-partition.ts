import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  collectLayoutLeafIdsInOrder,
  collectTerminalLayoutPaneLeafIds,
  resolveRootlessTerminalLayoutLeafId
} from '../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '../../../shared/workspace-layout/layout-fallback-counters'
import {
  leafShareRef,
  rowShareRef
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  cachedSessionRefsForSession,
  loadTiedSlice,
  tieWorkspaces
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { MAX_SLICED_WORKSPACES } from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

export function addStoredTabsAndLeaves(
  stored: WorkspaceSessionState,
  tabs: readonly { readonly id: string }[],
  tabSet: Set<string>,
  leafSet: Set<string>
): void {
  for (const tab of tabs) {
    tabSet.add(tab.id)
    const layout = stored.terminalLayoutsByTabId?.[tab.id]
    if (!layout) {
      continue
    }
    const leaves = collectTerminalLayoutPaneLeafIds(layout)
    for (const leafId of leaves) {
      leafSet.add(leafId)
    }
    if (leaves.length === 0) {
      const fallbackLeaf = resolveRootlessTerminalLayoutLeafId(layout)
      if (fallbackLeaf) {
        leafSet.add(fallbackLeaf)
      }
    }
  }
}

/**
 * Partition terminal tab and leaf IDs across owned vs foreign workspaces using the canonical
 * loaded layout model so reminted pane IDs match `windowViewRecordOf`.
 * Loads only the workspaces touched by `record` (and any tied workspaces) instead of the whole partition.
 */
export function collectPartitionedTabAndLeafIds(
  stored: WorkspaceSessionState,
  record: WindowViewRecord,
  isOwned: (workspaceKey: string) => boolean,
  partition: ExecutionHostId,
  hints?: {
    foreignWorkspaces: readonly string[]
    ownedWorkspaces: readonly string[]
    allRecordWorkspacesOwned: boolean
  }
): {
  ownedTabIds: Set<string>
  foreignTabIds: Set<string>
  ownedLeafIds: Set<string>
  foreignLeafIds: Set<string>
} {
  const ownedTabIds = new Set<string>()
  const foreignTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  const foreignLeafIds = new Set<string>()
  const recordTabIds = [
    ...Object.keys(record.panes ?? {}),
    ...Object.keys(record.terminalRows ?? {})
  ]
  const recordLeafIds = Object.keys(record.scrollback ?? {})
  if (recordTabIds.length === 0 && recordLeafIds.length === 0) {
    return { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds }
  }
  const ctx = nameBasedLoadContext()
  const seedRefs = [...recordTabIds.map(rowShareRef), ...recordLeafIds.map(leafShareRef)]
  let seedWorkspaces: readonly string[] | null = record.workspaces
  if (record.workspaces.length > MAX_SLICED_WORKSPACES && hints) {
    const cached = cachedSessionRefsForSession(stored, partition)
    const allLeavesIndexed =
      cached !== null &&
      recordLeafIds.every((leafId) => cached.refs.keysFor(leafShareRef(leafId)).size > 0)
    const maxHintSeeds = MAX_SLICED_WORKSPACES / 2
    if (
      cached &&
      hints.foreignWorkspaces.length <= maxHintSeeds &&
      (hints.allRecordWorkspacesOwned || allLeavesIndexed)
    ) {
      seedWorkspaces = hints.foreignWorkspaces
    } else if (cached && hints.ownedWorkspaces.length <= maxHintSeeds && allLeavesIndexed) {
      seedWorkspaces = hints.ownedWorkspaces
    } else {
      seedWorkspaces = null
    }
  }
  const tied = seedWorkspaces
    ? tieWorkspaces([stored], seedWorkspaces, seedRefs, partition, { adaptiveCap: true })
    : null
  const sliced = tied ? loadTiedSlice(partition, stored, tied, ctx, { forRead: true }) : null
  if (!sliced) {
    recordLayoutFallback('window_view_fence.partition_ids_whole_load')
  }
  const loaded = sliced?.loaded ?? loadWorkspaceLayoutWithoutReport(partition, stored, ctx)
  for (const [workspaceKey, workspace] of Object.entries(loaded.layout.workspaces)) {
    const owned = isOwned(workspaceKey)
    const tabSet = owned ? ownedTabIds : foreignTabIds
    const leafSet = owned ? ownedLeafIds : foreignLeafIds
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      tabSet.add(tab.entityId)
      for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
        leafSet.add(leafId)
      }
    }
  }
  const storedTabs = sliced ? sliced.slice.tabsByWorktree : stored.tabsByWorktree
  for (const [workspaceKey, tabs] of Object.entries(storedTabs ?? {})) {
    const owned = isOwned(workspaceKey)
    addStoredTabsAndLeaves(
      stored,
      tabs,
      owned ? ownedTabIds : foreignTabIds,
      owned ? ownedLeafIds : foreignLeafIds
    )
  }
  return { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds }
}
