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
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { createBrowserWorkspaceOwnershipPredicate } from './browser-workspace-ownership-predicate'
import {
  addStoredTabsAndLeaves,
  collectPartitionedTabAndLeafIds
} from './window-view-record-tab-leaf-partition'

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
  incomingTabsByWorktree?: WorkspaceSessionState['tabsByWorktree']
): { ownedTabIds: Set<string>; ownedLeafIds: Set<string> } {
  const ownedTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  const foreignTabIds = new Set<string>()
  for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    if (isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)) {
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

function setProp<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    })
    return
  }
  target[key] = value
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
      setProp(merged, key, value)
    } else {
      hasOwnedStored = true
    }
  }
  let hasOwnedIncoming = false
  for (const [key, value] of Object.entries(incoming)) {
    if (isOwned(key)) {
      setProp(merged, key, value)
      hasOwnedIncoming = true
    } else {
      onForeignRejected?.()
    }
  }
  if (!hasOwnedIncoming && (stored === undefined || (omitIfUnchangedPatch && !hasOwnedStored))) {
    return undefined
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
    if ((requireOwn && !Object.hasOwn(incoming, field)) || incomingMap === undefined) {
      return
    }
    const merged = mergeOwnedRecord(storedMap, incomingMap, isOwned, onForeignRejected, requireOwn)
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
  const hasTabOrLeafEntries =
    Object.keys(record.panes ?? {}).length > 0 ||
    Object.keys(record.scrollback ?? {}).length > 0 ||
    Object.keys(record.terminalRows ?? {}).length > 0
  if (!hasTabOrLeafEntries) {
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
      ...(record.panes !== undefined ? { panes: {} } : {}),
      ...(record.scrollback !== undefined ? { scrollback: {} } : {}),
      ...(record.terminalRows !== undefined ? { terminalRows: {} } : {}),
      ...(record.tabLabels !== undefined
        ? { tabLabels: filterRecordByKeys(record.tabLabels, ownsWorkspace) }
        : {}),
      ...(record.browserTabs !== undefined
        ? { browserTabs: filterRecordByKeys(record.browserTabs, ownsWorkspace) }
        : {})
    }
  }
  const foreignStored = workspaceKeys(stored).filter((ws) => !ownsWorkspace(ws))
  // Single-window identity: when this sender owns every workspace in both the record and stored
  // partition, preserve every map entry untouched (including window-only tabs and reminted leaves).
  if (allRecordWorkspacesOwned && foreignStored.length === 0) {
    return record
  }
  const { ownedTabIds, foreignTabIds, ownedLeafIds, foreignLeafIds } =
    collectPartitionedTabAndLeafIds(stored, record, ownsWorkspace, partition, {
      foreignWorkspaces: foreignStored,
      ownedWorkspaces,
      allRecordWorkspacesOwned
    })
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
