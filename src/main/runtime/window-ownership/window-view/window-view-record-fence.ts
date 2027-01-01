import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { workspaceKeys } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { setSafeProp } from '#shared/workspace-layout/persistence/stored-record-fields'
import type { WindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  createBrowserWorkspaceOwnershipPredicate,
  type SplitWorkspaceShareContext
} from '../browser-workspace-ownership-predicate'
import { mergeProtectedEntriesSetValue } from './window-view-protected-entry-merge'
import {
  collectOwnedTabAndLeafIds,
  collectPartitionedTabAndLeafIds,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-tab-leaf-partition'
import type { SavedPartitionCacheOwner } from '../../terminal/surface/saved-partition-layout-cache'

export { collectOwnedTabAndLeafIds, isOwnedBySender, type WorkspaceOwnerLookup }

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

type OwnedRecordMerge<T> = {
  stored: Readonly<Record<string, T>> | undefined
  incoming: Readonly<Record<string, T>> | undefined
  isOwned: (key: string) => boolean
  onForeignRejected?: () => void
  omitIfUnchangedPatch?: boolean
  canDropStored?: (key: string) => boolean
  mergeProtectedValue?: (storedValue: T, incomingValue: T) => T
}

export function mergeOwnedRecord<T>({
  stored,
  incoming,
  isOwned,
  onForeignRejected,
  omitIfUnchangedPatch,
  canDropStored,
  mergeProtectedValue
}: OwnedRecordMerge<T>): Record<string, T> | undefined {
  if (incoming === undefined) {
    return stored ? { ...stored } : undefined
  }
  const merged: Record<string, T> = {}
  let hasOwnedStored = false
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (!isOwned(key) || (canDropStored && !canDropStored(key) && !Object.hasOwn(incoming, key))) {
      setSafeProp(merged, key, value)
    } else {
      hasOwnedStored = true
    }
  }
  let hasOwnedIncoming = false
  for (const [key, value] of Object.entries(incoming)) {
    if (isOwned(key)) {
      const nextValue =
        mergeProtectedValue &&
        canDropStored &&
        !canDropStored(key) &&
        stored !== undefined &&
        Object.hasOwn(stored, key)
          ? mergeProtectedValue(stored[key]!, value)
          : value
      setSafeProp(merged, key, nextValue)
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

type OwnedWorkspaceMapsMerge = {
  stored: WorkspaceSessionState
  incoming: WorkspaceSessionPatch
  next: WorkspaceSessionPatch
  ownsWorkspace: (key: string) => boolean
  ownsTab: (tabId: string) => boolean
  requireOwn: boolean
  onForeignRejected?: () => void
  splitShare?: SplitWorkspaceShareContext
  canDropWorkspace?: (key: string) => boolean
  canDropTab?: (tabId: string) => boolean
}

export function mergeOwnedWorkspaceMaps({
  stored,
  incoming,
  next,
  ownsWorkspace,
  ownsTab,
  requireOwn,
  onForeignRejected,
  splitShare,
  canDropWorkspace,
  canDropTab
}: OwnedWorkspaceMapsMerge): void {
  const makeLazyBrowserPredicate = (pred: (key: string) => boolean): ((key: string) => boolean) => {
    let cached: ((key: string) => boolean) | null = null
    return (key: string): boolean => {
      cached ??= createBrowserWorkspaceOwnershipPredicate(
        stored,
        pred,
        incoming,
        undefined,
        splitShare
      )
      return cached(key)
    }
  }
  const ownsBrowserWorkspace = makeLazyBrowserPredicate(ownsWorkspace)
  const canDropBrowserWorkspace = canDropWorkspace
    ? makeLazyBrowserPredicate(canDropWorkspace)
    : undefined
  const mergeField = (
    field: keyof WorkspaceSessionPatch,
    storedMap: Readonly<Record<string, unknown>> | undefined,
    incomingMap: Readonly<Record<string, unknown>> | undefined,
    isOwned: (key: string) => boolean,
    canDropStored?: (key: string) => boolean
  ): void => {
    if (
      requireOwn
        ? !Object.hasOwn(incoming, field) || incomingMap === undefined
        : incomingMap === undefined && storedMap === undefined
    ) {
      return
    }
    const merged = mergeOwnedRecord({
      stored: storedMap,
      incoming: incomingMap ?? {},
      isOwned,
      onForeignRejected,
      omitIfUnchangedPatch: requireOwn,
      canDropStored,
      mergeProtectedValue: canDropStored
        ? (storedValue, incomingValue) =>
            mergeProtectedEntriesSetValue(field, storedValue, incomingValue)
        : undefined
    })
    if (merged === undefined) {
      Reflect.deleteProperty(next, field)
    } else {
      Object.assign(next, { [field]: merged })
    }
  }
  const wsFields = [
    'activeFileIdByWorktree',
    'activeBrowserTabIdByWorktree',
    'activeTabTypeByWorktree',
    'activeTabIdByWorktree',
    'activeGroupIdByWorktree',
    'lastVisitedAtByWorktreeId'
  ] as const
  for (const field of wsFields) {
    mergeField(field, stored[field], incoming[field], ownsWorkspace, canDropWorkspace)
  }
  mergeField(
    'browserPagesByWorkspace',
    stored.browserPagesByWorkspace,
    incoming.browserPagesByWorkspace,
    ownsBrowserWorkspace,
    canDropBrowserWorkspace
  )
  mergeField(
    'localOnlyScrollbackByTabId',
    stored.localOnlyScrollbackByTabId,
    incoming.localOnlyScrollbackByTabId,
    ownsTab,
    canDropTab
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
