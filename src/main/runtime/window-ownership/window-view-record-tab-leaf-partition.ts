import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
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
  MAX_ADAPTIVE_SLICED_WORKSPACES,
  tieWorkspaces
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { MAX_SLICED_WORKSPACES } from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import {
  peekSavedPartition,
  readSavedPartition,
  type SavedPartitionCacheOwner
} from '../terminal/surface/saved-partition-layout-cache'
import {
  buildTerminalGroupIdByEntityId,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'
import type { WorkspaceShareLookup } from './window-view-split-fence'

export type WorkspaceOwnerLookup = (workspace: WorkspaceIdentity) => string

export function isOwnedBySender(
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId,
  rawKey: string
): boolean {
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(rawKey) ?? partition
  const workspaceKey = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
  return ownerOf(workspaceIdentityOf(hostId, workspaceKey)) === senderWindowKey
}

export function collectOwnedTabAndLeafIds(
  stored: WorkspaceSessionState,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId,
  incomingTabsByWorktree?: WorkspaceSessionState['tabsByWorktree'],
  shareOf?: WorkspaceShareLookup
): { ownedTabIds: Set<string>; ownedLeafIds: Set<string> } {
  const ownedTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  const foreignTabIds = new Set<string>()
  const splitShare: SplitWorkspaceShareContext | undefined = shareOf
    ? { senderWindowKey, partition, shareOf }
    : undefined
  for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    const share = splitShare ? resolveWorkspaceShareForKey(splitShare, workspaceKey) : undefined
    if (share?.kind === 'groups') {
      const groupByEntity = buildTerminalGroupIdByEntityId(stored, workspaceKey)
      const ownsWhole = isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)
      const ownedTabs: typeof tabs = []
      for (const tab of tabs ?? []) {
        const groupId = groupByEntity.get(tab.id)
        if (groupId !== undefined ? share.groupIds.has(groupId) : ownsWhole) {
          ownedTabs.push(tab)
        } else {
          foreignTabIds.add(tab.id)
        }
      }
      if (ownedTabs.length > 0) {
        addStoredTabsAndLeaves(stored, ownedTabs, ownedTabIds, ownedLeafIds)
      }
    } else if (
      share?.kind !== 'none' &&
      isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)
    ) {
      addStoredTabsAndLeaves(stored, tabs, ownedTabIds, ownedLeafIds)
    } else {
      for (const tab of tabs ?? []) {
        foreignTabIds.add(tab.id)
      }
    }
  }
  for (const [workspaceKey, tabs] of Object.entries(incomingTabsByWorktree ?? {})) {
    if (!isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)) {
      continue
    }
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string' && !foreignTabIds.has(tab.id)) {
        ownedTabIds.add(tab.id)
      }
    }
  }
  return { ownedTabIds, ownedLeafIds }
}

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
  },
  cacheOwner?: SavedPartitionCacheOwner | null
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
  // Reuse the single cached saved-partition load on large records instead of re-loading the whole partition.
  const cachedPartition =
    cacheOwner && record.workspaces.length > MAX_SLICED_WORKSPACES
      ? (peekSavedPartition(partition, stored, cacheOwner) ??
        (record.workspaces.length > MAX_ADAPTIVE_SLICED_WORKSPACES
          ? readSavedPartition(partition, stored, cacheOwner).load
          : null))
      : null
  if (cachedPartition) {
    const refs = cachedPartition.refs
    if (refs) {
      for (const tabId of recordTabIds) {
        for (const wsKey of refs.byKey.keysFor(rowShareRef(tabId))) {
          ;(isOwned(wsKey) ? ownedTabIds : foreignTabIds).add(tabId)
        }
      }
      for (const leafId of recordLeafIds) {
        for (const wsKey of refs.byKey.keysFor(leafShareRef(leafId))) {
          ;(isOwned(wsKey) ? ownedLeafIds : foreignLeafIds).add(leafId)
        }
      }
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        const expected = collectPartitionedTabAndLeafIds(
          stored,
          record,
          isOwned,
          partition,
          hints,
          null
        )
        for (const tabId of recordTabIds) {
          if (
            ownedTabIds.has(tabId) !== expected.ownedTabIds.has(tabId) ||
            foreignTabIds.has(tabId) !== expected.foreignTabIds.has(tabId)
          ) {
            throw new Error(
              `[layout-cache-oracle] fence tab partition mismatch host=${partition} tabId=${tabId}`
            )
          }
        }
        for (const leafId of recordLeafIds) {
          if (
            ownedLeafIds.has(leafId) !== expected.ownedLeafIds.has(leafId) ||
            foreignLeafIds.has(leafId) !== expected.foreignLeafIds.has(leafId)
          ) {
            throw new Error(
              `[layout-cache-oracle] fence leaf partition mismatch host=${partition} leafId=${leafId}`
            )
          }
        }
      }
      return { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds }
    }
    const loaded = cachedPartition.loaded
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
    for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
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
