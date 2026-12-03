import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import {
  collectTerminalLayoutPaneLeafIds,
  resolveRootlessTerminalLayoutLeafId
} from '../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'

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
  partition: ExecutionHostId
): { ownedTabIds: Set<string>; ownedLeafIds: Set<string> } {
  const ownedTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    if (!isOwnedBySender(ownerOf, senderWindowKey, partition, workspaceKey)) {
      continue
    }
    for (const tab of tabs) {
      ownedTabIds.add(tab.id)
      const layout = stored.terminalLayoutsByTabId?.[tab.id]
      if (layout) {
        const leaves = collectTerminalLayoutPaneLeafIds(layout)
        for (const leafId of leaves) {
          ownedLeafIds.add(leafId)
        }
        if (leaves.length === 0) {
          const fallbackLeaf = resolveRootlessTerminalLayoutLeafId(layout)
          if (fallbackLeaf) {
            ownedLeafIds.add(fallbackLeaf)
          }
        }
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
      Object.defineProperty(filtered, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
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

function mergeField<K extends keyof WorkspaceSessionPatch, V>(
  incoming: WorkspaceSessionPatch,
  next: WorkspaceSessionPatch,
  field: K,
  storedMap: Readonly<Record<string, V>> | undefined,
  incomingMap: Readonly<Record<string, V>> | undefined,
  isOwned: (key: string) => boolean,
  requireOwn: boolean
): void {
  if ((requireOwn && !Object.hasOwn(incoming, field)) || incomingMap === undefined) {
    return
  }
  Object.assign(next, { [field]: mergeOwnedRecord(storedMap, incomingMap, isOwned) })
}

export function mergeOwnedWorkspaceMaps(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionPatch,
  next: WorkspaceSessionPatch,
  ownsWorkspace: (key: string) => boolean,
  ownsTab: (tabId: string) => boolean,
  requireOwn: boolean
): void {
  mergeField(
    incoming,
    next,
    'activeFileIdByWorktree',
    stored.activeFileIdByWorktree,
    incoming.activeFileIdByWorktree,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'activeBrowserTabIdByWorktree',
    stored.activeBrowserTabIdByWorktree,
    incoming.activeBrowserTabIdByWorktree,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'activeTabTypeByWorktree',
    stored.activeTabTypeByWorktree,
    incoming.activeTabTypeByWorktree,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'activeTabIdByWorktree',
    stored.activeTabIdByWorktree,
    incoming.activeTabIdByWorktree,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'activeGroupIdByWorktree',
    stored.activeGroupIdByWorktree,
    incoming.activeGroupIdByWorktree,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'lastVisitedAtByWorktreeId',
    stored.lastVisitedAtByWorktreeId,
    incoming.lastVisitedAtByWorktreeId,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'browserPagesByWorkspace',
    stored.browserPagesByWorkspace,
    incoming.browserPagesByWorkspace,
    ownsWorkspace,
    requireOwn
  )
  mergeField(
    incoming,
    next,
    'localOnlyScrollbackByTabId',
    stored.localOnlyScrollbackByTabId,
    incoming.localOnlyScrollbackByTabId,
    ownsTab,
    requireOwn
  )
}

/** Fence a WindowViewRecord so a sender only writes view/facts for workspaces it owns. */
export function fenceWindowViewRecord(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup
): WindowViewRecord | undefined {
  if (!record) {
    return undefined
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const ownedWorkspaces = record.workspaces.filter(ownsWorkspace)
  const { ownedTabIds, ownedLeafIds } = collectOwnedTabAndLeafIds(
    stored,
    ownerOf,
    senderWindowKey,
    partition
  )
  const ownsTab = (tabId: string): boolean => ownedTabIds.has(tabId)
  const ownsLeaf = (leafId: string): boolean => ownedLeafIds.has(leafId)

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
