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
import { workspaceKeys } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { setSafeProp } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  buildTerminalGroupIdByEntityId,
  createBrowserWorkspaceOwnershipPredicate,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'
import type { WorkspaceShareLookup } from './window-view-split-fence'
import {
  addStoredTabsAndLeaves,
  collectPartitionedTabAndLeafIds
} from './window-view-record-tab-leaf-partition'
import type { SavedPartitionCacheOwner } from '../terminal/surface/saved-partition-layout-cache'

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
      setSafeProp(filtered, key, value)
    }
  }
  return filtered
}

export function mergeOwnedRecord<T>(
  stored: Readonly<Record<string, T>> | undefined,
  incoming: Readonly<Record<string, T>> | undefined,
  isOwned: (key: string) => boolean,
  onForeignRejected?: () => void,
  omitIfUnchangedPatch?: boolean
): Record<string, T> | undefined {
  if (incoming === undefined) {
    return stored ? { ...stored } : undefined
  }
  const merged: Record<string, T> = {}
  let hasOwnedStored = false
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (!isOwned(key)) {
      setSafeProp(merged, key, value)
    } else {
      hasOwnedStored = true
    }
  }
  let hasOwnedIncoming = false
  for (const [key, value] of Object.entries(incoming)) {
    if (isOwned(key)) {
      setSafeProp(merged, key, value)
      hasOwnedIncoming = true
    } else {
      onForeignRejected?.()
    }
  }
  if (!hasOwnedIncoming && (stored === undefined || (omitIfUnchangedPatch && !hasOwnedStored))) {
    return undefined
  }
  if (!hasOwnedIncoming && !hasOwnedStored && stored !== undefined) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every stored entry is foreign and preserved untouched, so identity avoids allocating an equal copy.
    return stored as Record<string, T>
  }
  return merged
}

export function mergeOwnedWorkspaceMaps(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  next: WorkspaceSessionPatch,
  ownsWorkspace: (key: string) => boolean,
  ownsTab: (tabId: string) => boolean,
  requireOwn: boolean,
  onForeignRejected?: () => void,
  splitShare?: SplitWorkspaceShareContext
): void {
  let ownsBrowserWorkspaceCache: ((key: string) => boolean) | null = null
  const ownsBrowserWorkspace = (key: string): boolean => {
    ownsBrowserWorkspaceCache ??= createBrowserWorkspaceOwnershipPredicate(
      stored,
      ownsWorkspace,
      incoming,
      undefined,
      splitShare
    )
    return ownsBrowserWorkspaceCache(key)
  }
  const mergeField = (
    field: keyof WorkspaceSessionPatch,
    storedMap: Readonly<Record<string, unknown>> | undefined,
    incomingMap: Readonly<Record<string, unknown>> | undefined,
    isOwned: (key: string) => boolean
  ): void => {
    if (requireOwn) {
      if ((requireOwn && !Object.hasOwn(incoming, field)) || incomingMap === undefined) {
        return
      }
    } else if (incomingMap === undefined && storedMap === undefined) {
      return
    }
    const merged = mergeOwnedRecord(
      storedMap,
      incomingMap ?? {},
      isOwned,
      onForeignRejected,
      requireOwn
    )
    if (merged === undefined) {
      Reflect.deleteProperty(next, field)
    } else {
      Object.assign(next, { [field]: merged })
    }
  }
  for (const field of [
    'activeFileIdByWorktree',
    'activeBrowserTabIdByWorktree',
    'activeTabTypeByWorktree',
    'activeTabIdByWorktree',
    'activeGroupIdByWorktree',
    'lastVisitedAtByWorktreeId'
  ] as const) {
    mergeField(field, stored[field], incoming[field], ownsWorkspace)
  }
  mergeField(
    'browserPagesByWorkspace',
    stored.browserPagesByWorkspace,
    incoming.browserPagesByWorkspace,
    ownsBrowserWorkspace
  )
  mergeField(
    'localOnlyScrollbackByTabId',
    stored.localOnlyScrollbackByTabId,
    incoming.localOnlyScrollbackByTabId,
    ownsTab
  )
}

/** Fence a WindowViewRecord so a sender only writes view/facts for workspaces it owns. */
export function fenceWindowViewRecordByWorkspace(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean,
  cacheOwner?: SavedPartitionCacheOwner | null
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
  const hasTabOrLeafEntries =
    Object.keys(record.panes ?? {}).length > 0 ||
    Object.keys(record.scrollback ?? {}).length > 0 ||
    Object.keys(record.terminalRows ?? {}).length > 0
  let ownsTab: (tabId: string) => boolean = () => false
  let ownsLeaf: (leafId: string) => boolean = () => false
  if (hasTabOrLeafEntries) {
    const foreignStored = workspaceKeys(stored).filter((ws) => !ownsWorkspace(ws))
    // Single-window identity: when this sender owns every workspace in both the record and stored
    // partition, preserve every map entry untouched (including window-only tabs and reminted leaves).
    if (allRecordWorkspacesOwned && foreignStored.length === 0) {
      return record
    }
    const { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds } =
      collectPartitionedTabAndLeafIds(
        stored,
        record,
        ownsWorkspace,
        partition,
        {
          foreignWorkspaces: foreignStored,
          ownedWorkspaces,
          allRecordWorkspacesOwned
        },
        cacheOwner
      )
    const allowWindowOnly = allRecordWorkspacesOwned && ownedWorkspaces.length > 0
    ownsTab = (tabId: string): boolean =>
      ownedTabIds.has(tabId) || (allowWindowOnly && !foreignTabIds.has(tabId))
    ownsLeaf = (leafId: string): boolean =>
      ownedLeafIds.has(leafId) || (allowWindowOnly && !foreignLeafIds.has(leafId))
  }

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
