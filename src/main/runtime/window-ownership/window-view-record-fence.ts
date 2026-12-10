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
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { workspaceKeys } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { MAX_SLICED_WORKSPACES } from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { setSafeProp } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { createBrowserWorkspaceOwnershipPredicate } from './browser-workspace-ownership-predicate'
import {
  collectOwnedTabAndLeafIdsByPredicate,
  collectPartitionedTabAndLeafIds
} from './window-view-record-tab-leaf-partition'
import {
  peekSavedPartition,
  type SavedPartitionCacheOwner
} from '../terminal/surface/saved-partition-layout-cache'

export type WorkspaceOwnerLookup = (workspace: WorkspaceIdentity) => string

const assignSafeProp = <T>(target: Record<string, T>, key: string, value: T): void => {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    setSafeProp(target, key, value)
  } else {
    target[key] = value
  }
}

export function isOwnedBySender(
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId,
  rawKey: string
): boolean {
  if (!rawKey.includes('|') && !rawKey.startsWith('worktree:')) {
    return ownerOf(workspaceIdentityOf(partition, rawKey)) === senderWindowKey
  }
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(rawKey) ?? partition
  const workspaceKey = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
  return ownerOf(workspaceIdentityOf(hostId, workspaceKey)) === senderWindowKey
}

export function createMemoizedOwnsWorkspace(
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId
): (rawKey: string) => boolean {
  const cache = new Map<string, boolean>()
  return (rawKey) => {
    let owned = cache.get(rawKey)
    if (owned === undefined) {
      owned = isOwnedBySender(ownerOf, senderWindowKey, partition, rawKey)
      cache.set(rawKey, owned)
    }
    return owned
  }
}

export function collectOwnedTabAndLeafIds(
  stored: WorkspaceSessionState,
  ownerOf: WorkspaceOwnerLookup,
  senderWindowKey: string,
  partition: ExecutionHostId,
  incomingTabsByWorktree?: WorkspaceSessionState['tabsByWorktree']
): { ownedTabIds: Set<string>; ownedLeafIds: Set<string> } {
  return collectOwnedTabAndLeafIdsByPredicate(
    stored,
    createMemoizedOwnsWorkspace(ownerOf, senderWindowKey, partition),
    incomingTabsByWorktree
  )
}

export function filterRecordByKeys<T>(
  record: Readonly<Record<string, T>> | undefined,
  keep: (key: string) => boolean
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const filtered: Record<string, T> = {}
  for (const key in record) {
    if (Object.hasOwn(record, key) && keep(key)) {
      assignSafeProp(filtered, key, record[key]!)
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
  if (stored) {
    for (const key in stored) {
      if (Object.hasOwn(stored, key)) {
        if (!isOwned(key)) {
          assignSafeProp(merged, key, stored[key]!)
        } else {
          hasOwnedStored = true
        }
      }
    }
  }
  let hasOwnedIncoming = false
  for (const key in incoming) {
    if (Object.hasOwn(incoming, key)) {
      if (isOwned(key)) {
        assignSafeProp(merged, key, incoming[key]!)
        hasOwnedIncoming = true
      } else {
        onForeignRejected?.()
      }
    }
  }
  if (!hasOwnedIncoming && (stored === undefined || (omitIfUnchangedPatch && !hasOwnedStored))) {
    return undefined
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN && !hasOwnedIncoming && !hasOwnedStored && stored !== undefined) {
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
  onForeignRejected?: () => void
): void {
  let ownsBrowserWorkspaceCache: ((key: string) => boolean) | null = null
  const ownsBrowserWorkspace = (key: string): boolean => {
    ownsBrowserWorkspaceCache ??= createBrowserWorkspaceOwnershipPredicate(
      stored,
      ownsWorkspace,
      incoming
    )
    return ownsBrowserWorkspaceCache(key)
  }
  const mergeField = (
    field: keyof WorkspaceSessionPatch,
    storedMap: Readonly<Record<string, unknown>> | undefined,
    incomingMap: Readonly<Record<string, unknown>> | undefined,
    isOwned: (key: string) => boolean
  ): void => {
    if (requireOwn || !ORCA_LAYOUT_OWNER_IS_MAIN) {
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
  const ownsWorkspace = createMemoizedOwnsWorkspace(ownerOf, senderWindowKey, partition)
  const ownedWorkspaces = record.workspaces.filter(ownsWorkspace)
  const allRecordWorkspacesOwned = ownedWorkspaces.length === record.workspaces.length
  const hasTabOrLeafEntries =
    Object.keys(record.panes ?? {}).length > 0 ||
    Object.keys(record.scrollback ?? {}).length > 0 ||
    Object.keys(record.terminalRows ?? {}).length > 0
  let ownsTab: (tabId: string) => boolean = () => false
  let ownsLeaf: (leafId: string) => boolean = () => false
  if (hasTabOrLeafEntries) {
    // Skip the whole-partition key scan only when warm saved refs already answer tab/leaf ownership in O(1).
    const hasWarmRefs =
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      cacheOwner != null &&
      peekSavedPartition(partition, stored, cacheOwner)?.refs !== undefined
    const needsForeignStored =
      !hasWarmRefs ||
      record.workspaces.length > MAX_SLICED_WORKSPACES ||
      (allRecordWorkspacesOwned && ownedWorkspaces.length === 0)
    const foreignStored = needsForeignStored
      ? workspaceKeys(stored).filter((ws) => !ownsWorkspace(ws))
      : undefined
    // Single-window identity: when this sender owns every workspace in both the record and stored
    // partition, preserve every map entry untouched (including window-only tabs and reminted leaves).
    if (allRecordWorkspacesOwned && foreignStored !== undefined && foreignStored.length === 0) {
      return record
    }
    const { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds } =
      collectPartitionedTabAndLeafIds(
        stored,
        record,
        ownsWorkspace,
        partition,
        foreignStored !== undefined
          ? {
              foreignWorkspaces: foreignStored,
              ownedWorkspaces,
              allRecordWorkspacesOwned
            }
          : undefined,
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
