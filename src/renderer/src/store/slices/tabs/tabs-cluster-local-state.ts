import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import {
  isTabClusterColor,
  normalizeTabClusterName
} from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import {
  normalizedTabClusterLayout,
  orderTabIntoClusterRun,
  tabClusterMemberIds
} from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import type { AppState } from '../../types'
import { findGroupForTab, findTabAndWorktree } from './tab-group-state'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

export type TabClusterPatch = Partial<Pick<TabCluster, 'name' | 'color' | 'collapsed'>>

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** Local mirror of main's repair: members contiguous, metadata shared, pinned tabs ungrouped. */
function clusterLayoutPatch(
  state: AppState,
  worktreeId: string,
  tabs: readonly Tab[],
  groups: readonly TabGroup[]
): Partial<AppState> | null {
  const { tabs: nextTabs, orders } = normalizedTabClusterLayout(
    tabs,
    groups.map((group) => group.tabOrder)
  )
  const nextGroups = groups.map((group, index) => {
    const order = orders[index]!
    return sameIds(group.tabOrder, order) ? group : { ...group, tabOrder: order }
  })
  const previousTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const previousGroups = state.groupsByWorktree[worktreeId] ?? []
  const tabsChanged =
    nextTabs.length !== previousTabs.length ||
    nextTabs.some((tab, index) => tab !== previousTabs[index])
  const groupsChanged =
    nextGroups.length !== previousGroups.length ||
    nextGroups.some((group, index) => group !== previousGroups[index])
  if (!tabsChanged && !groupsChanged) {
    return null
  }
  return {
    unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [[worktreeId, nextTabs]]),
    groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [[worktreeId, nextGroups]])
  }
}

export function setClusterLocally(
  state: AppState,
  tabId: string,
  cluster: TabCluster | null
): Partial<AppState> | null {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  if (!found || (cluster !== null && found.tab.isPinned)) {
    return null
  }
  const { worktreeId } = found
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const group = findGroupForTab(state.groupsByWorktree, worktreeId, found.tab.groupId)
  let nextCluster = cluster
  let joiningMembers: string[] = []
  if (cluster && group) {
    joiningMembers = tabClusterMemberIds(group.tabOrder, tabs, cluster.id).filter(
      (id) => id !== tabId
    )
    const existing = joiningMembers
      .map((id) => tabs.find((tab) => tab.id === id)?.cluster)
      .find((candidate) => candidate !== undefined)
    if (existing) {
      nextCluster = existing
    } else {
      const name = normalizeTabClusterName(cluster.name)
      if (name === null || !isTabClusterColor(cluster.color)) {
        return null
      }
      nextCluster = { ...cluster, name }
    }
  }
  const nextTabs = tabs.map((tab) => {
    if (tab.id !== tabId) {
      return tab
    }
    if (nextCluster === null) {
      if (tab.cluster === undefined) {
        return tab
      }
      const next = { ...tab }
      delete next.cluster
      return next
    }
    return { ...tab, cluster: nextCluster }
  })
  const nextGroups =
    nextCluster && group && joiningMembers.length > 0
      ? groups.map((entry) =>
          entry.id === group.id
            ? {
                ...entry,
                tabOrder: orderTabIntoClusterRun(entry.tabOrder, nextTabs, tabId, nextCluster.id)
              }
            : entry
        )
      : groups
  return clusterLayoutPatch(state, worktreeId, nextTabs, nextGroups)
}

export function updateClusterLocally(
  state: AppState,
  tabId: string,
  patch: TabClusterPatch
): Partial<AppState> | null {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  const clusterId = found?.tab.cluster?.id
  if (!found || clusterId === undefined) {
    return null
  }
  if (patch.name !== undefined && normalizeTabClusterName(patch.name) === null) {
    return null
  }
  if (patch.color !== undefined && !isTabClusterColor(patch.color)) {
    return null
  }
  const { worktreeId } = found
  const group = findGroupForTab(state.groupsByWorktree, worktreeId, found.tab.groupId)
  if (!group) {
    return null
  }
  const members = new Set(
    tabClusterMemberIds(group.tabOrder, state.unifiedTabsByWorktree[worktreeId] ?? [], clusterId)
  )
  const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => {
    if (!members.has(tab.id) || !tab.cluster) {
      return tab
    }
    const next: TabCluster = { ...tab.cluster }
    if (patch.name !== undefined) {
      next.name = normalizeTabClusterName(patch.name)!
    }
    if (patch.color !== undefined) {
      next.color = patch.color
    }
    if (patch.collapsed !== undefined) {
      if (patch.collapsed) {
        next.collapsed = true
      } else {
        delete next.collapsed
      }
    }
    return { ...tab, cluster: next }
  })
  return clusterLayoutPatch(state, worktreeId, tabs, state.groupsByWorktree[worktreeId] ?? [])
}

export function moveClusterLocally(
  state: AppState,
  tabId: string,
  index: number
): Partial<AppState> | null {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  const clusterId = found?.tab.cluster?.id
  if (!found || clusterId === undefined) {
    return null
  }
  const { worktreeId } = found
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const group = groups.find((entry) => entry.id === found.tab.groupId)
  if (!group) {
    return null
  }
  const members = tabClusterMemberIds(group.tabOrder, tabs, clusterId)
  if (members.length === 0) {
    return null
  }
  const memberSet = new Set(members)
  const remaining = group.tabOrder.filter((id) => !memberSet.has(id))
  const gap = Math.max(0, Math.min(index, remaining.length))
  const tabOrder = [...remaining.slice(0, gap), ...members, ...remaining.slice(gap)]
  const nextGroups = groups.map((entry) => (entry.id === group.id ? { ...entry, tabOrder } : entry))
  return clusterLayoutPatch(state, worktreeId, tabs, nextGroups)
}
