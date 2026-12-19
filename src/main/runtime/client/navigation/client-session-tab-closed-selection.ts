import type { RuntimeMobileSessionClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdentityKey, worktreeIdsEqual } from '../../../../shared/worktree/id'
import {
  emptyClientSessionTabSelection,
  type ClientSessionTabSelection,
  type ClientSessionTabTopology
} from './client-session-tab-selection-projection'

export type StoredClientSessionTabSelection = {
  selection: ClientSessionTabSelection
  revision: number
  shouldPersist: boolean
  closedTabIds: ReadonlySet<string>
  /** What this client was shown while its pick was still there; not persisted. */
  topologyBeforeClose?: ClientSessionTabTopology
}

function topLevelTabId(tab: RuntimeMobileSessionClientTab): string {
  return tab.type === 'terminal' ? tab.parentTabId : tab.id
}

/** A client's state in a workspace before it picks a tab: it follows the host's selection. */
export function unpickedClientSessionTabState(): StoredClientSessionTabSelection {
  return {
    selection: emptyClientSessionTabSelection(),
    revision: 0,
    shouldPersist: false,
    closedTabIds: new Set<string>()
  }
}

/** The closed tabs still hidden once `tabId` (and its top-level tab) opens again. */
export function reopenedClientSessionTabIds(
  snapshot: RuntimeMobileSessionTabsResult,
  previous: ReadonlySet<string>,
  tabId: string
): Set<string> {
  const tab = snapshot.tabs.find((candidate) => candidate.id === tabId)
  const closedTabIds = new Set(previous)
  closedTabIds.delete(tabId)
  if (tab) {
    closedTabIds.delete(topLevelTabId(tab))
  }
  return closedTabIds
}

export function projectWithoutClosedClientSessionTabs(
  snapshot: RuntimeMobileSessionTabsResult,
  closedTabIds: ReadonlySet<string>
): { snapshot: RuntimeMobileSessionTabsResult; retainedClosedTabIds: ReadonlySet<string> } {
  if (closedTabIds.size === 0) {
    return { snapshot, retainedClosedTabIds: closedTabIds }
  }
  const presentTabIds = new Set(snapshot.tabs.flatMap((tab) => [tab.id, topLevelTabId(tab)]))
  const retainedClosedTabIds = new Set(
    [...closedTabIds].filter((tabId) => presentTabIds.has(tabId))
  )
  if (retainedClosedTabIds.size === 0) {
    return { snapshot, retainedClosedTabIds }
  }
  const tabs = snapshot.tabs.filter(
    (tab) => !retainedClosedTabIds.has(tab.id) && !retainedClosedTabIds.has(topLevelTabId(tab))
  )
  const tabGroups = snapshot.tabGroups?.map((group) => {
    const tabOrder = group.tabOrder.filter((tabId) => !retainedClosedTabIds.has(tabId))
    return {
      ...group,
      tabOrder,
      activeTabId:
        group.activeTabId && tabOrder.includes(group.activeTabId) ? group.activeTabId : null
    }
  })
  return {
    snapshot: { ...snapshot, tabs, ...(tabGroups ? { tabGroups } : {}) },
    retainedClosedTabIds
  }
}

export function forgetClosedClientSessionSelection(
  selection: ClientSessionTabSelection,
  existingClosedTabIds: ReadonlySet<string>,
  tabIds: readonly string[]
): {
  selection: ClientSessionTabSelection
  closedTabIds: ReadonlySet<string>
  selectionChanged: boolean
  closureChanged: boolean
} {
  const forgotten = new Set(tabIds)
  const closedTabIds = new Set([...existingClosedTabIds, ...forgotten])
  const activeTabId =
    selection.activeTabId && forgotten.has(selection.activeTabId) ? null : selection.activeTabId
  // Why: the group picks stay so the next projection moves them by the close rule.
  return {
    selection: { ...selection, activeTabId },
    closedTabIds,
    selectionChanged: activeTabId !== selection.activeTabId,
    closureChanged: closedTabIds.size !== existingClosedTabIds.size
  }
}

export type ClosedClientWorktreeIndex = {
  byIdentity: Map<string, Map<string, Set<string>>>
  identitiesByClient: Map<string, Set<string>>
}

export function createClosedClientWorktreeIndex(): ClosedClientWorktreeIndex {
  return { byIdentity: new Map(), identitiesByClient: new Map() }
}

export function syncClosedClientWorktreeIndex(
  index: ClosedClientWorktreeIndex,
  clientNavigationId: string,
  worktreeId: string,
  hasClosed: boolean
): void {
  const identity = worktreeIdentityKey(worktreeId)
  if (hasClosed) {
    let byClient = index.byIdentity.get(identity)
    if (!byClient) {
      byClient = new Map()
      index.byIdentity.set(identity, byClient)
    }
    let keys = byClient.get(clientNavigationId)
    if (!keys) {
      keys = new Set()
      byClient.set(clientNavigationId, keys)
    }
    keys.add(worktreeId)
    let identities = index.identitiesByClient.get(clientNavigationId)
    if (!identities) {
      identities = new Set()
      index.identitiesByClient.set(clientNavigationId, identities)
    }
    identities.add(identity)
    return
  }
  const byClient = index.byIdentity.get(identity)
  const keys = byClient?.get(clientNavigationId)
  if (!keys?.delete(worktreeId) || keys.size > 0) {
    return
  }
  byClient!.delete(clientNavigationId)
  if (byClient!.size === 0) {
    index.byIdentity.delete(identity)
  }
  const identities = index.identitiesByClient.get(clientNavigationId)
  if (identities?.delete(identity) && identities.size === 0) {
    index.identitiesByClient.delete(clientNavigationId)
  }
}

export function clearClosedClientIndexForClient(
  index: ClosedClientWorktreeIndex,
  clientNavigationId: string
): void {
  const identities = index.identitiesByClient.get(clientNavigationId)
  if (!identities) {
    return
  }
  for (const identity of identities) {
    const byClient = index.byIdentity.get(identity)
    if (byClient?.delete(clientNavigationId) && byClient.size === 0) {
      index.byIdentity.delete(identity)
    }
  }
  index.identitiesByClient.delete(clientNavigationId)
}

export function forgetClosedClientSessionTabsByWorktree(
  statesByClient: ReadonlyMap<string, Map<string, StoredClientSessionTabSelection>>,
  index: ClosedClientWorktreeIndex,
  worktreeId: string,
  tabIds: readonly string[],
  sees: (clientNavigationId: string) => boolean = () => true
): boolean {
  let persistedSelectionChanged = false
  for (const [clientNavigationId, statesByWorktree] of statesByClient) {
    if (!sees(clientNavigationId)) {
      continue
    }
    const state = statesByWorktree.get(worktreeId)
    if (!state) {
      continue
    }
    const closed = forgetClosedClientSessionSelection(state.selection, state.closedTabIds, tabIds)
    if (!closed.selectionChanged && !closed.closureChanged) {
      continue
    }
    statesByWorktree.set(worktreeId, {
      ...state,
      selection: closed.selection,
      revision: state.revision + 1,
      closedTabIds: closed.closedTabIds
    })
    syncClosedClientWorktreeIndex(
      index,
      clientNavigationId,
      worktreeId,
      closed.closedTabIds.size > 0
    )
    persistedSelectionChanged ||= state.shouldPersist && closed.selectionChanged
  }
  return persistedSelectionChanged
}
/** Unhides `tabId` across matching clients of a workspace's list when the host republishes it; true if any hid it. */
export function reopenClosedTabForAllClients(
  statesByClient: ReadonlyMap<string, Map<string, StoredClientSessionTabSelection>>,
  index: ClosedClientWorktreeIndex,
  worktreeId: string,
  tabId: string,
  sees: (clientNavigationId: string) => boolean = () => true
): boolean {
  const byClient = index.byIdentity.get(worktreeIdentityKey(worktreeId))
  if (!byClient) {
    return false
  }
  let reopened = false
  for (const [clientNavigationId, keys] of byClient) {
    if (!sees(clientNavigationId)) {
      continue
    }
    const statesByWorktree = statesByClient.get(clientNavigationId)
    if (!statesByWorktree) {
      clearClosedClientIndexForClient(index, clientNavigationId)
      continue
    }
    for (const key of keys) {
      const state = statesByWorktree.get(key)
      if (!state || state.closedTabIds.size === 0) {
        syncClosedClientWorktreeIndex(index, clientNavigationId, key, false)
        continue
      }
      if (
        !state.closedTabIds.has(tabId) ||
        (key !== worktreeId && !worktreeIdsEqual(key, worktreeId))
      ) {
        continue
      }
      const closedTabIds = new Set(state.closedTabIds)
      closedTabIds.delete(tabId)
      statesByWorktree.set(key, { ...state, revision: state.revision + 1, closedTabIds })
      syncClosedClientWorktreeIndex(index, clientNavigationId, key, closedTabIds.size > 0)
      reopened = true
    }
  }
  return reopened
}

/** Batch variant for startup/crash recovery: indexes recovered worktrees once and skips empty hidden sets. */
export function reopenManyClosedTabsForAllClients(
  statesByClient: ReadonlyMap<string, Map<string, StoredClientSessionTabSelection>>,
  index: ClosedClientWorktreeIndex,
  tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>,
  sees: (worktreeId: string, clientNavigationId: string) => boolean = () => true
): boolean {
  if (tabIdsByWorktree.size === 0 || index.byIdentity.size === 0) {
    return false
  }
  let reopened = false
  const byIdentity = new Map<string, Set<string>>()
  for (const [worktreeId, tabIds] of tabIdsByWorktree) {
    const identity = worktreeIdentityKey(worktreeId)
    if (!index.byIdentity.has(identity)) {
      continue
    }
    let merged = byIdentity.get(identity)
    if (!merged) {
      merged = new Set()
      byIdentity.set(identity, merged)
    }
    for (const tabId of tabIds) {
      merged.add(tabId)
    }
  }
  for (const [identity, tabIds] of byIdentity) {
    const byClient = index.byIdentity.get(identity)
    if (!byClient) {
      continue
    }
    for (const [clientNavigationId, keys] of byClient) {
      const statesByWorktree = statesByClient.get(clientNavigationId)
      if (!statesByWorktree) {
        clearClosedClientIndexForClient(index, clientNavigationId)
        continue
      }
      for (const key of keys) {
        if (!sees(key, clientNavigationId)) {
          continue
        }
        const state = statesByWorktree.get(key)
        if (!state || state.closedTabIds.size === 0) {
          syncClosedClientWorktreeIndex(index, clientNavigationId, key, false)
          continue
        }
        let closedTabIds: Set<string> | null = null
        for (const tabId of tabIds) {
          if (state.closedTabIds.has(tabId)) {
            closedTabIds ??= new Set(state.closedTabIds)
            closedTabIds.delete(tabId)
          }
        }
        if (closedTabIds) {
          statesByWorktree.set(key, { ...state, revision: state.revision + 1, closedTabIds })
          syncClosedClientWorktreeIndex(index, clientNavigationId, key, closedTabIds.size > 0)
          reopened = true
        }
      }
    }
  }
  return reopened
}
