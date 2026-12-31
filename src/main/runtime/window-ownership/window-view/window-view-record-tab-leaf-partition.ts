import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  collectLayoutLeafIdsInOrder,
  collectTerminalLayoutPaneLeafIds,
  resolveRootlessTerminalLayoutLeafId
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '#shared/workspace-layout/layout-fallback-counters'
import {
  leafShareRef,
  rowShareRef
} from '#shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  cachedSessionRefsForSession,
  loadTiedSlice,
  MAX_ADAPTIVE_SLICED_WORKSPACES,
  tieWorkspaces
} from '#shared/workspace-layout/persistence/workspace-layout-load-ties'
import type { LoadedWorkspaceLayoutRead } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import { MAX_SLICED_WORKSPACES } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import {
  peekSavedPartition,
  readSavedPartition,
  type SavedPartitionCacheOwner
} from '../../terminal/surface/saved-partition-layout-cache'
import type { PartitionLoad } from '../../terminal/surface/workspace-layout-partition-reload'
import {
  buildTerminalGroupIdByEntityId,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from '../browser-workspace-ownership-predicate'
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

type TabAndLeafOwnership = {
  ownedTabIds: Set<string>
  foreignTabIds: Set<string>
  ownedLeafIds: Set<string>
  foreignLeafIds: Set<string>
}

type RecordWorkspaceHints = {
  foreignWorkspaces: readonly string[]
  ownedWorkspaces: readonly string[]
  allRecordWorkspacesOwned: boolean
}

type RecordIds = { tabIds: readonly string[]; leafIds: readonly string[] }

type IsOwnedWorkspace = (workspaceKey: string) => boolean

function emptyOwnership(): TabAndLeafOwnership {
  return {
    ownedTabIds: new Set(),
    foreignTabIds: new Set(),
    ownedLeafIds: new Set(),
    foreignLeafIds: new Set()
  }
}

/** Large records reuse the cached load of the whole partition. Only the largest ones fill that cache. */
function savedLoadForLargeRecord(
  stored: WorkspaceSessionState,
  workspaceCount: number,
  partition: ExecutionHostId,
  cacheOwner: SavedPartitionCacheOwner | null | undefined
): PartitionLoad | null {
  if (!cacheOwner || workspaceCount <= MAX_SLICED_WORKSPACES) {
    return null
  }
  const cached = peekSavedPartition(partition, stored, cacheOwner)
  if (cached || workspaceCount <= MAX_ADAPTIVE_SLICED_WORKSPACES) {
    return cached
  }
  return readSavedPartition(partition, stored, cacheOwner).load
}

function ownershipFromRefs(
  { byKey }: NonNullable<PartitionLoad['refs']>,
  { tabIds, leafIds }: RecordIds,
  isOwned: IsOwnedWorkspace
): TabAndLeafOwnership {
  const ids = emptyOwnership()
  for (const tabId of tabIds) {
    for (const workspaceKey of byKey.keysFor(rowShareRef(tabId))) {
      ;(isOwned(workspaceKey) ? ids.ownedTabIds : ids.foreignTabIds).add(tabId)
    }
  }
  for (const leafId of leafIds) {
    for (const workspaceKey of byKey.keysFor(leafShareRef(leafId))) {
      ;(isOwned(workspaceKey) ? ids.ownedLeafIds : ids.foreignLeafIds).add(leafId)
    }
  }
  return ids
}

/** `tabsByWorktree` adds the saved rows and panes of the same workspaces, which can differ from the loaded ones. */
function ownershipFromLayout(
  { layout }: Pick<LoadedWorkspaceLayoutRead, 'layout'>,
  stored: WorkspaceSessionState,
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] | undefined,
  isOwned: IsOwnedWorkspace
): TabAndLeafOwnership {
  const ids = emptyOwnership()
  const setsFor = (workspaceKey: string): [Set<string>, Set<string>] =>
    isOwned(workspaceKey)
      ? [ids.ownedTabIds, ids.ownedLeafIds]
      : [ids.foreignTabIds, ids.foreignLeafIds]
  for (const [workspaceKey, workspace] of Object.entries(layout.workspaces)) {
    const [tabSet, leafSet] = setsFor(workspaceKey)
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
  for (const [workspaceKey, tabs] of Object.entries(tabsByWorktree ?? {})) {
    addStoredTabsAndLeaves(stored, tabs, ...setsFor(workspaceKey))
  }
  return ids
}

function assertSameOwnership(
  actual: TabAndLeafOwnership,
  expected: TabAndLeafOwnership,
  { tabIds, leafIds }: RecordIds,
  partition: ExecutionHostId
): void {
  for (const tabId of tabIds) {
    if (
      actual.ownedTabIds.has(tabId) !== expected.ownedTabIds.has(tabId) ||
      actual.foreignTabIds.has(tabId) !== expected.foreignTabIds.has(tabId)
    ) {
      throw new Error(
        `[layout-cache-oracle] fence tab partition mismatch host=${partition} tabId=${tabId}`
      )
    }
  }
  for (const leafId of leafIds) {
    if (
      actual.ownedLeafIds.has(leafId) !== expected.ownedLeafIds.has(leafId) ||
      actual.foreignLeafIds.has(leafId) !== expected.foreignLeafIds.has(leafId)
    ) {
      throw new Error(
        `[layout-cache-oracle] fence leaf partition mismatch host=${partition} leafId=${leafId}`
      )
    }
  }
}

/** The workspaces a slice starts from, or null when a slice would be too large or could miss an ID. */
function seedWorkspacesFor(
  stored: WorkspaceSessionState,
  record: WindowViewRecord,
  leafIds: readonly string[],
  partition: ExecutionHostId,
  hints: RecordWorkspaceHints | undefined
): readonly string[] | null {
  if (record.workspaces.length <= MAX_SLICED_WORKSPACES || !hints) {
    return record.workspaces
  }
  const cached = cachedSessionRefsForSession(stored, partition)
  if (!cached) {
    return null
  }
  // One side is enough: a slice adds every holder of an indexed ID, and a full owner keeps any ID not known as foreign.
  const allLeavesIndexed = leafIds.every(
    (leafId) => cached.refs.keysFor(leafShareRef(leafId)).size > 0
  )
  const maxHintSeeds = MAX_SLICED_WORKSPACES / 2
  if (
    hints.foreignWorkspaces.length <= maxHintSeeds &&
    (hints.allRecordWorkspacesOwned || allLeavesIndexed)
  ) {
    return hints.foreignWorkspaces
  }
  return hints.ownedWorkspaces.length <= maxHintSeeds && allLeavesIndexed
    ? hints.ownedWorkspaces
    : null
}

/**
 * Partition terminal tab and leaf IDs across owned vs foreign workspaces using the canonical
 * loaded layout model so reminted pane IDs match `windowViewRecordOf`.
 * Loads only the workspaces touched by `record` (and any tied workspaces) instead of the whole partition.
 */
export function collectPartitionedTabAndLeafIds(
  stored: WorkspaceSessionState,
  record: WindowViewRecord,
  isOwned: IsOwnedWorkspace,
  partition: ExecutionHostId,
  hints?: RecordWorkspaceHints,
  cacheOwner?: SavedPartitionCacheOwner | null
): TabAndLeafOwnership {
  const recordIds: RecordIds = {
    tabIds: [...Object.keys(record.panes ?? {}), ...Object.keys(record.terminalRows ?? {})],
    leafIds: Object.keys(record.scrollback ?? {})
  }
  const { tabIds, leafIds } = recordIds
  if (tabIds.length === 0 && leafIds.length === 0) {
    return emptyOwnership()
  }

  const saved = savedLoadForLargeRecord(stored, record.workspaces.length, partition, cacheOwner)
  if (saved?.refs) {
    const ids = ownershipFromRefs(saved.refs, recordIds, isOwned)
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
      assertSameOwnership(ids, expected, recordIds, partition)
    }
    return ids
  }
  if (saved) {
    return ownershipFromLayout(saved.loaded, stored, stored.tabsByWorktree, isOwned)
  }

  const context = nameBasedLoadContext()
  const seedWorkspaces = seedWorkspacesFor(stored, record, leafIds, partition, hints)
  const seedRefs = [...tabIds.map(rowShareRef), ...leafIds.map(leafShareRef)]
  const tied =
    seedWorkspaces &&
    tieWorkspaces([stored], seedWorkspaces, seedRefs, partition, { adaptiveCap: true })
  const sliced = tied && loadTiedSlice(partition, stored, tied, context, { forRead: true })
  if (sliced) {
    return ownershipFromLayout(sliced.loaded, stored, sliced.slice.tabsByWorktree, isOwned)
  }
  recordLayoutFallback('window_view_fence.partition_ids_whole_load')
  const loaded = loadWorkspaceLayoutWithoutReport(partition, stored, context)
  return ownershipFromLayout(loaded, stored, stored.tabsByWorktree, isOwned)
}
