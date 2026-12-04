import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import {
  isTabClusterColor,
  normalizeTabClusterName
} from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import {
  nextTabClusterColor,
  nextTabClusterName,
  tabClusterMemberIds,
  tabClusterRuns
} from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import type { AppState } from '../../types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { mirrorTabClusterToHost } from './tabs-host-mirroring'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findGroupForTab, findTabAndWorktree } from './tab-group-state'
import {
  moveClusterLocally,
  setClusterLocally,
  updateClusterLocally
} from './tabs-cluster-local-state'

/** The metadata main will store for a join: an existing run's copy wins over the request. */
function resolvedClusterForJoin(
  state: AppState,
  worktreeId: string,
  groupId: string,
  cluster: TabCluster | null
): TabCluster | null | undefined {
  if (!cluster) {
    return null
  }
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const group = findGroupForTab(state.groupsByWorktree, worktreeId, groupId)
  const existing = group
    ? tabClusterMemberIds(group.tabOrder, tabs, cluster.id)
        .map((id) => tabs.find((tab) => tab.id === id)?.cluster)
        .find((candidate) => candidate !== undefined)
    : undefined
  if (existing) {
    return existing
  }
  const name = normalizeTabClusterName(cluster.name)
  return name !== null && isTabClusterColor(cluster.color) ? { ...cluster, name } : undefined
}

export function createTabsClusterActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<
  TabsSlice,
  | 'setTabCluster'
  | 'createTabCluster'
  | 'updateTabCluster'
  | 'moveTabCluster'
  | 'toggleTabClusterCollapsed'
  | 'ungroupTabCluster'
  | 'closeTabCluster'
> {
  function recordFeatureInteraction(): void {
    void get().recordFeatureInteraction?.('terminal-tabs')
  }

  function send(
    command: Parameters<typeof sendLayoutCommandToOwner>[1],
    worktreeId: string,
    asToday: () => void,
    opts?: { recordInteraction?: boolean }
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      asToday()
      if (opts?.recordInteraction !== false) {
        recordFeatureInteraction()
      }
      return
    }
    const sent = sendLayoutCommandToOwner(worktreeId, command, {
      apply: () => {
        if (opts?.recordInteraction !== false) {
          recordFeatureInteraction()
        }
      },
      asToday: () => {
        asToday()
        if (opts?.recordInteraction !== false) {
          recordFeatureInteraction()
        }
      }
    })
    if (!sent) {
      asToday()
      if (opts?.recordInteraction !== false) {
        recordFeatureInteraction()
      }
    }
  }

  return {
    setTabCluster: (tabId, cluster, opts) => {
      const found = findTabAndWorktree(get().unifiedTabsByWorktree, tabId)
      if (!found) {
        return
      }
      send(
        { type: 'setTabCluster', tabId, cluster },
        found.worktreeId,
        () => set((state) => setClusterLocally(state, tabId, cluster) ?? state),
        opts
      )
      const mirrored = resolvedClusterForJoin(get(), found.worktreeId, found.tab.groupId, cluster)
      if (mirrored !== undefined) {
        mirrorTabClusterToHost(get(), tabId, mirrored)
      }
    },

    createTabCluster: (tabId, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found || found.tab.isPinned || found.tab.cluster) {
        return null
      }
      const tabs = state.unifiedTabsByWorktree[found.worktreeId] ?? []
      const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, found.tab.groupId)
      if (!group) {
        return null
      }
      const runs = tabClusterRuns(group.tabOrder, tabs)
      const cluster: TabCluster = {
        id: createNonSecureContextUuid(),
        name: nextTabClusterName(runs),
        color: nextTabClusterColor(runs)
      }
      get().setTabCluster(tabId, cluster, opts)
      return cluster
    },

    updateTabCluster: (tabId, patch, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      const clusterId = found?.tab.cluster?.id
      if (!found || clusterId === undefined) {
        return
      }
      send(
        {
          type: 'updateTabCluster',
          tabId,
          groupId: found.tab.groupId,
          clusterId,
          ...patch
        },
        found.worktreeId,
        () => set((current) => updateClusterLocally(current, tabId, patch) ?? current),
        opts
      )
      const updatedCluster: TabCluster = { ...found.tab.cluster! }
      if (patch.name !== undefined) {
        const name = normalizeTabClusterName(patch.name)
        if (name === null) {
          return
        }
        updatedCluster.name = name
      }
      if (patch.color !== undefined) {
        if (!isTabClusterColor(patch.color)) {
          return
        }
        updatedCluster.color = patch.color
      }
      if (patch.collapsed !== undefined) {
        if (patch.collapsed) {
          updatedCluster.collapsed = true
        } else {
          delete updatedCluster.collapsed
        }
      }
      mirrorTabClusterToHost(get(), tabId, updatedCluster)
    },

    moveTabCluster: (tabId, index, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      const clusterId = found?.tab.cluster?.id
      if (!found || clusterId === undefined) {
        return
      }
      send(
        {
          type: 'moveTabCluster',
          tabId,
          groupId: found.tab.groupId,
          clusterId,
          index
        },
        found.worktreeId,
        () => set((current) => moveClusterLocally(current, tabId, index) ?? current),
        opts
      )
    },

    toggleTabClusterCollapsed: (tabId, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      const cluster = found?.tab.cluster
      if (!found || !cluster) {
        return false
      }
      const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, found.tab.groupId)
      const activeTabId = group?.activeTabId ?? null
      const members = group
        ? tabClusterMemberIds(
            group.tabOrder,
            state.unifiedTabsByWorktree[found.worktreeId] ?? [],
            cluster.id
          )
        : []
      const activeInside = activeTabId !== null && members.includes(activeTabId)
      // A stored-collapsed group holding the active tab renders expanded, so a click collapses it again.
      const collapsing = cluster.collapsed !== true || activeInside
      if (collapsing && group && activeInside) {
        const start = group.tabOrder.indexOf(members[0]!)
        const end = group.tabOrder.indexOf(members.at(-1)!)
        const outside =
          group.tabOrder[end + 1] ?? (start > 0 ? group.tabOrder[start - 1] : undefined)
        if (!outside) {
          return false
        }
        get().activateTab(outside)
      }
      get().updateTabCluster(tabId, { collapsed: collapsing }, opts)
      return true
    },

    ungroupTabCluster: (tabId, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      const cluster = found?.tab.cluster
      if (!found || !cluster) {
        return
      }
      const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, found.tab.groupId)
      if (!group) {
        return
      }
      const members = tabClusterMemberIds(
        group.tabOrder,
        state.unifiedTabsByWorktree[found.worktreeId] ?? [],
        cluster.id
      )
      for (const memberId of members) {
        get().setTabCluster(memberId, null, { recordInteraction: false })
      }
      if (opts?.recordInteraction !== false) {
        recordFeatureInteraction()
      }
    },

    closeTabCluster: (tabId, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      const cluster = found?.tab.cluster
      if (!found || !cluster) {
        return
      }
      const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, found.tab.groupId)
      if (!group) {
        return
      }
      const members = tabClusterMemberIds(
        group.tabOrder,
        state.unifiedTabsByWorktree[found.worktreeId] ?? [],
        cluster.id
      )
      get().closeUnifiedTabs(members)
      if (opts?.recordInteraction !== false) {
        recordFeatureInteraction()
      }
    }
  }
}
