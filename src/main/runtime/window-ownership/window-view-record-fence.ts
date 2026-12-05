import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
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
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { createBrowserWorkspaceOwnershipPredicate } from './browser-workspace-ownership-predicate'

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

function addStoredTabsAndLeaves(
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

export function collectOwnedTabAndLeafIds(
  stored: WorkspaceSessionState,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId
): { ownedTabIds: Set<string>; ownedLeafIds: Set<string> } {
  const ownedTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    if (isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)) {
      addStoredTabsAndLeaves(stored, tabs, ownedTabIds, ownedLeafIds)
    }
  }
  return { ownedTabIds, ownedLeafIds }
}

/**
 * Partition terminal tab and leaf IDs across owned vs foreign workspaces using the canonical
 * loaded layout model so reminted pane IDs match `windowViewRecordOf`.
 */
function collectPartitionedTabAndLeafIds(
  stored: WorkspaceSessionState,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId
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
  const loaded = loadWorkspaceLayoutWithoutReport(partition, stored, nameBasedLoadContext())
  for (const [workspaceKey, workspace] of Object.entries(loaded.layout.workspaces)) {
    const owned = isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)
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
    const owned = isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)
    addStoredTabsAndLeaves(
      stored,
      tabs,
      owned ? ownedTabIds : foreignTabIds,
      owned ? ownedLeafIds : foreignLeafIds
    )
  }
  return { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds }
}

function setProp<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  })
}

export function filterRecordByKeys<T>(
  record: Readonly<Record<string, T>> | undefined,
  keep: (key: string) => boolean
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const filtered: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (keep(key)) {
      setProp(filtered, key, value)
    }
  }
  return filtered
}

export function mergeOwnedRecord<T>(
  stored: Readonly<Record<string, T>> | undefined,
  incoming: Readonly<Record<string, T>> | undefined,
  isOwned: (key: string) => boolean
): Record<string, T> | undefined {
  if (incoming === undefined) {
    return stored ? { ...stored } : undefined
  }
  const merged: Record<string, T> = {}
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (!isOwned(key)) {
      setProp(merged, key, value)
    }
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (isOwned(key)) {
      setProp(merged, key, value)
    }
  }
  return merged
}

export function mergeOwnedWorkspaceMaps(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  next: WorkspaceSessionPatch,
  ownsWorkspace: (key: string) => boolean,
  ownsTab: (tabId: string) => boolean,
  requireOwn: boolean
): void {
  const ownsBrowserWorkspace = createBrowserWorkspaceOwnershipPredicate(
    stored,
    ownsWorkspace,
    incoming
  )
  const pairs: readonly [
    keyof WorkspaceSessionPatch,
    Readonly<Record<string, unknown>> | undefined,
    Readonly<Record<string, unknown>> | undefined,
    (key: string) => boolean
  ][] = [
    [
      'activeFileIdByWorktree',
      stored.activeFileIdByWorktree,
      incoming.activeFileIdByWorktree,
      ownsWorkspace
    ],
    [
      'activeBrowserTabIdByWorktree',
      stored.activeBrowserTabIdByWorktree,
      incoming.activeBrowserTabIdByWorktree,
      ownsWorkspace
    ],
    [
      'activeTabTypeByWorktree',
      stored.activeTabTypeByWorktree,
      incoming.activeTabTypeByWorktree,
      ownsWorkspace
    ],
    [
      'activeTabIdByWorktree',
      stored.activeTabIdByWorktree,
      incoming.activeTabIdByWorktree,
      ownsWorkspace
    ],
    [
      'activeGroupIdByWorktree',
      stored.activeGroupIdByWorktree,
      incoming.activeGroupIdByWorktree,
      ownsWorkspace
    ],
    [
      'lastVisitedAtByWorktreeId',
      stored.lastVisitedAtByWorktreeId,
      incoming.lastVisitedAtByWorktreeId,
      ownsWorkspace
    ],
    [
      'browserPagesByWorkspace',
      stored.browserPagesByWorkspace,
      incoming.browserPagesByWorkspace,
      ownsBrowserWorkspace
    ],
    [
      'localOnlyScrollbackByTabId',
      stored.localOnlyScrollbackByTabId,
      incoming.localOnlyScrollbackByTabId,
      ownsTab
    ]
  ]
  for (const [field, storedMap, incomingMap, isOwned] of pairs) {
    if ((requireOwn && !Object.hasOwn(incoming, field)) || incomingMap === undefined) {
      continue
    }
    Object.assign(next, { [field]: mergeOwnedRecord(storedMap, incomingMap, isOwned) })
  }
}

/** Fence a WindowViewRecord so a sender only writes view/facts for workspaces it owns. */
export function fenceWindowViewRecordByWorkspace(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean
): WindowViewRecord | undefined {
  if (!record) {
    return undefined
  }
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    return record
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const ownedWorkspaces = record.workspaces.filter(ownsWorkspace)
  const allRecordWorkspacesOwned = ownedWorkspaces.length === record.workspaces.length
  const hasForeignStored = workspaceKeys(stored).some((ws) => !ownsWorkspace(ws))
  // Single-window identity: when this sender owns every workspace in both the record and stored
  // partition, preserve every map entry untouched (including window-only tabs and reminted leaves).
  if (allRecordWorkspacesOwned && !hasForeignStored) {
    return record
  }
  const { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds } =
    collectPartitionedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const allowWindowOnly = allRecordWorkspacesOwned && ownedWorkspaces.length > 0
  const ownsTab = (tabId: string): boolean =>
    ownedTabIds.has(tabId) || (allowWindowOnly && !foreignTabIds.has(tabId))
  const ownsLeaf = (leafId: string): boolean =>
    ownedLeafIds.has(leafId) || (allowWindowOnly && !foreignLeafIds.has(leafId))

  return {
    workspaces: ownedWorkspaces,
    ...(record.groups !== undefined
      ? { groups: filterRecordByKeys(record.groups, ownsWorkspace) }
      : {}),
    ...(record.lastFocusedAt !== undefined
      ? { lastFocusedAt: filterRecordByKeys(record.lastFocusedAt, ownsWorkspace) }
      : {}),
    ...(record.editorDrafts !== undefined
      ? { editorDrafts: filterRecordByKeys(record.editorDrafts, ownsWorkspace) }
      : {}),
    ...(record.panes !== undefined ? { panes: filterRecordByKeys(record.panes, ownsTab) } : {}),
    ...(record.scrollback !== undefined
      ? { scrollback: filterRecordByKeys(record.scrollback, ownsLeaf) }
      : {}),
    ...(record.terminalRows !== undefined
      ? { terminalRows: filterRecordByKeys(record.terminalRows, ownsTab) }
      : {}),
    ...(record.tabLabels !== undefined
      ? { tabLabels: filterRecordByKeys(record.tabLabels, ownsWorkspace) }
      : {}),
    ...(record.browserTabs !== undefined
      ? { browserTabs: filterRecordByKeys(record.browserTabs, ownsWorkspace) }
      : {})
  }
}
