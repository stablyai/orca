import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  collectOwnedTabAndLeafIds,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'

export { fenceWindowViewRecord, type WorkspaceOwnerLookup } from './window-view-record-fence'

const WORKSPACE_KEYED_FIELD_SET: ReadonlySet<string> = new Set([
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'browserPagesByWorkspace'
])

export type FencedWindowViewUpdate = {
  readonly activeWorkspace?: WindowOwnershipView['activeWorkspace']
  readonly activeRepoId?: WindowOwnershipView['activeRepoId']
}

function mergeOwnedRecord<T>(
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
      Object.defineProperty(merged, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (isOwned(key)) {
      Object.defineProperty(merged, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return merged
}

function mergeOwnedWorkspaceMaps(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  next: WorkspaceSessionPatch,
  ownsWorkspace: (key: string) => boolean,
  ownsTab: (tabId: string) => boolean,
  requireOwnProperty: boolean
): void {
  const has = (key: keyof WorkspaceSessionPatch): boolean =>
    !requireOwnProperty || Object.hasOwn(incoming, key)
  if (has('activeFileIdByWorktree') && incoming.activeFileIdByWorktree !== undefined) {
    next.activeFileIdByWorktree = mergeOwnedRecord(
      stored.activeFileIdByWorktree,
      incoming.activeFileIdByWorktree,
      ownsWorkspace
    )
  }
  if (has('activeBrowserTabIdByWorktree') && incoming.activeBrowserTabIdByWorktree !== undefined) {
    next.activeBrowserTabIdByWorktree = mergeOwnedRecord(
      stored.activeBrowserTabIdByWorktree,
      incoming.activeBrowserTabIdByWorktree,
      ownsWorkspace
    )
  }
  if (has('activeTabTypeByWorktree') && incoming.activeTabTypeByWorktree !== undefined) {
    next.activeTabTypeByWorktree = mergeOwnedRecord(
      stored.activeTabTypeByWorktree,
      incoming.activeTabTypeByWorktree,
      ownsWorkspace
    )
  }
  if (has('activeTabIdByWorktree') && incoming.activeTabIdByWorktree !== undefined) {
    next.activeTabIdByWorktree = mergeOwnedRecord(
      stored.activeTabIdByWorktree,
      incoming.activeTabIdByWorktree,
      ownsWorkspace
    )
  }
  if (has('activeGroupIdByWorktree') && incoming.activeGroupIdByWorktree !== undefined) {
    next.activeGroupIdByWorktree = mergeOwnedRecord(
      stored.activeGroupIdByWorktree,
      incoming.activeGroupIdByWorktree,
      ownsWorkspace
    )
  }
  if (has('lastVisitedAtByWorktreeId') && incoming.lastVisitedAtByWorktreeId !== undefined) {
    next.lastVisitedAtByWorktreeId = mergeOwnedRecord(
      stored.lastVisitedAtByWorktreeId,
      incoming.lastVisitedAtByWorktreeId,
      ownsWorkspace
    )
  }
  if (has('browserPagesByWorkspace') && incoming.browserPagesByWorkspace !== undefined) {
    next.browserPagesByWorkspace = mergeOwnedRecord(
      stored.browserPagesByWorkspace,
      incoming.browserPagesByWorkspace,
      ownsWorkspace
    )
  }
  if (has('localOnlyScrollbackByTabId') && incoming.localOnlyScrollbackByTabId !== undefined) {
    next.localOnlyScrollbackByTabId = mergeOwnedRecord(
      stored.localOnlyScrollbackByTabId,
      incoming.localOnlyScrollbackByTabId,
      ownsTab
    )
  }
}

export function extractWindowSelectionUpdate(
  source: Pick<
    WorkspaceSessionPatch,
    'activeRepoId' | 'activeWorkspaceKey' | 'activeWorkspaceExecutionHostId' | 'activeWorktreeId'
  >,
  partition: ExecutionHostId
): FencedWindowViewUpdate | null {
  const hasWorkspaceField =
    Object.hasOwn(source, 'activeWorkspaceKey') ||
    Object.hasOwn(source, 'activeWorktreeId') ||
    Object.hasOwn(source, 'activeWorkspaceExecutionHostId')
  const hasRepoField = Object.hasOwn(source, 'activeRepoId')
  if (!hasWorkspaceField && !hasRepoField) {
    return null
  }
  const update: {
    activeWorkspace?: WindowOwnershipView['activeWorkspace']
    activeRepoId?: WindowOwnershipView['activeRepoId']
  } = {}
  if (hasWorkspaceField) {
    const workspaceKey = getActiveSidebarWorkspaceId(
      source.activeWorkspaceKey ?? null,
      source.activeWorktreeId ?? null
    )
    if (workspaceKey) {
      const hostId = normalizeExecutionHostId(source.activeWorkspaceExecutionHostId) ?? partition
      update.activeWorkspace = { hostId, workspaceKey }
    } else {
      update.activeWorkspace = null
    }
  }
  if (hasRepoField) {
    update.activeRepoId = source.activeRepoId ?? null
  }
  return update
}

/** Fence a full session:set or shutdown save to only the sender's owned workspaces. */
export function fenceWindowSessionStateSave(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionState,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup
): {
  readonly state: WorkspaceSessionState
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const next: WorkspaceSessionState = { ...incoming }
  mergeOwnedWorkspaceMaps(
    stored,
    incoming,
    next,
    ownsWorkspace,
    (tabId) => ownedTabIds.has(tabId),
    false
  )

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = extractWindowSelectionUpdate(incoming, partition)
    next.activeRepoId = stored.activeRepoId
    next.activeWorkspaceKey = stored.activeWorkspaceKey
    next.activeWorkspaceExecutionHostId = stored.activeWorkspaceExecutionHostId
    next.activeWorktreeId = stored.activeWorktreeId
    next.activeTabId = stored.activeTabId
  }
  return { state: next, windowViewUpdate }
}

/** Fence a session:patch to only the sender's owned workspaces and route non-main unkeyed fields. */
export function fenceWindowSessionPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup
): {
  readonly patch: WorkspaceSessionPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const next: WorkspaceSessionPatch = { ...incoming }
  mergeOwnedWorkspaceMaps(
    stored,
    incoming,
    next,
    ownsWorkspace,
    (tabId) => ownedTabIds.has(tabId),
    true
  )

  let windowViewUpdate: FencedWindowViewUpdate | null = null
  if (senderWindowKey !== MAIN_WINDOW_KEY) {
    windowViewUpdate = extractWindowSelectionUpdate(incoming, partition)
    delete next.activeRepoId
    delete next.activeWorkspaceKey
    delete next.activeWorkspaceExecutionHostId
    delete next.activeWorktreeId
    delete next.activeTabId
  }
  return { patch: next, windowViewUpdate }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Fence a session:patch-entries payload before applying it to the stored partition. */
export function fenceWindowSessionEntriesPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionEntriesPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup
): {
  readonly entriesPatch: WorkspaceSessionEntriesPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
} {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const { ownedTabIds } = collectOwnedTabAndLeafIds(stored, ownerOf, senderWindowKey, partition)
  const ownsTab = (tabId: string): boolean => ownedTabIds.has(tabId)

  const { patch: fencedFields, windowViewUpdate } = fenceWindowSessionPatch(
    stored,
    incoming.fields,
    hostId,
    senderWindowKey,
    ownerOf
  )
  const fencedEntries: WorkspaceSessionEntriesPatch['entries'] = {}
  for (const [field, diff] of Object.entries(incoming.entries)) {
    if (!diff) {
      continue
    }
    const keepKey = WORKSPACE_KEYED_FIELD_SET.has(field)
      ? ownsWorkspace
      : field === 'localOnlyScrollbackByTabId'
        ? ownsTab
        : null
    if (!keepKey) {
      Object.assign(fencedEntries, { [field]: diff })
      continue
    }
    const rawSet: unknown = diff.set
    const filteredSet = isPlainRecord(rawSet) ? filterRecordByKeys(rawSet, keepKey) : undefined
    const filteredRemove = diff.remove?.filter(keepKey)
    const hasSet = filteredSet !== undefined && Object.keys(filteredSet).length > 0
    const hasRemove = filteredRemove !== undefined && filteredRemove.length > 0
    if (hasSet || hasRemove) {
      Object.assign(fencedEntries, {
        [field]: {
          ...(hasSet ? { set: filteredSet } : {}),
          ...(hasRemove ? { remove: filteredRemove } : {})
        }
      })
    }
  }
  return {
    entriesPatch: { fields: fencedFields, entries: fencedEntries },
    windowViewUpdate
  }
}
