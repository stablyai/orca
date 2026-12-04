import { normalizeMobileSessionTabSelection } from './mobile-session-tab-selection'
import { RuntimeHeadlessTabProperties } from './headless-tab-properties'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  buildHeadlessTabGroupMove,
  buildHeadlessTabGroupSplit
} from '../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { randomUUID } from 'node:crypto'
import { withSelectedTabs } from './headless-tab-group-selection'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabCluster } from '../../../../shared/workspace-layout/tab-groups/tab-cluster'
import {
  clearSnapshotTabCluster,
  normalizeSnapshotTabClusters
} from './mobile-session-tab-clusters'
import type { RuntimeMobileSessionTabOrder } from './mobile-session-tab-order'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'

export abstract class RuntimeHeadlessTabGroups extends RuntimeHeadlessTabProperties {
  protected abstract resolveMobileSessionHostTabId(
    ...args: Parameters<RuntimeMobileSessionTabOrder['resolveMobileSessionHostTabId']>
  ): ReturnType<RuntimeMobileSessionTabOrder['resolveMobileSessionHostTabId']>

  protected abstract normalizeMobileSessionTabOrder(
    ...args: Parameters<RuntimeMobileSessionTabOrder['normalizeMobileSessionTabOrder']>
  ): ReturnType<RuntimeMobileSessionTabOrder['normalizeMobileSessionTabOrder']>

  protected abstract toMobileSessionTabsResult(
    ...args: Parameters<
      OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']
    >
  ): ReturnType<OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']>

  protected moveHeadlessMobileSessionTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: RuntimeMobileSessionTabMove
  ): RuntimeMobileSessionTabMoveResult {
    if (move.kind === 'split') {
      return this.splitHeadlessMobileSessionTabGroup(worktreeId, snapshot, move)
    }
    if (move.kind === 'move-to-group') {
      return this.moveHeadlessMobileSessionTabToGroup(worktreeId, snapshot, move)
    }
    if (move.kind !== 'reorder') {
      throw new Error('renderer_unavailable')
    }
    const hostTabId = this.resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    const targetGroup = this.requireHeadlessTargetGroup(snapshot, move.targetGroupId)
    const tabOrder = this.normalizeMobileSessionTabOrder(snapshot, targetGroup, move.tabOrder)
    // Mobile reorders a flat order: a moved member leaves its group, and a split group keeps one run.
    const clusterNormalized = normalizeSnapshotTabClusters(snapshot, tabOrder, hostTabId)
    const orderIndexByParentTabId = new Map(tabOrder.map((tabId, index) => [tabId, index]))
    const nextTabs = [...clusterNormalized.tabs].sort((a, b) => {
      const aParent = a.type === 'terminal' ? a.parentTabId : a.id
      const bParent = b.type === 'terminal' ? b.parentTabId : b.id
      const aIndex = orderIndexByParentTabId.get(aParent) ?? Number.MAX_SAFE_INTEGER
      const bIndex = orderIndexByParentTabId.get(bParent) ?? Number.MAX_SAFE_INTEGER
      return aIndex - bIndex
    })
    // Reorder only the addressed group or multi-group siblings disappear.
    const existingGroups = snapshot.tabGroups ?? []
    const nextGroups = existingGroups.some((group) => group.id === targetGroup.id)
      ? existingGroups.map((group) =>
          group.id === targetGroup.id ? { ...group, tabOrder } : group
        )
      : [{ ...targetGroup, tabOrder }]
    const nextSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      tabGroups: nextGroups,
      tabs: nextTabs
    })
    this.persistHeadlessTabGroups(
      worktreeId,
      nextGroups,
      snapshot.tabGroupLayout,
      clusterNormalized.clusterByTabId
    )
    // Storing can place a bot's Home; publish what was stored.
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return { moved: true }
  }

  // Persist headless split groups or snapshot rebuilds coalesce them back into one.
  protected splitHeadlessMobileSessionTabGroup(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Extract<RuntimeMobileSessionTabMove, { kind: 'split' }>
  ): RuntimeMobileSessionTabMoveResult {
    const hostTabId = this.resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    this.requireHeadlessTargetGroup(snapshot, move.targetGroupId)
    const split = buildHeadlessTabGroupSplit({
      groups: snapshot.tabGroups ?? [],
      layout: snapshot.tabGroupLayout,
      tabId: hostTabId,
      targetGroupId: move.targetGroupId,
      splitDirection: move.splitDirection,
      newGroupId: randomUUID()
    })
    if (!split) {
      // Renderer treats an unsplittable drop (e.g. last tab onto its own group)
      // as a no-op; mirror that instead of churning the snapshot.
      return { moved: true }
    }
    const groups = withSelectedTabs(snapshot.tabGroups ?? [], split.groups, hostTabId)
    // A split moves the tab to another pane, which leaves its cluster.
    const cleared = clearSnapshotTabCluster(snapshot, hostTabId)
    // Top-level selection follows the new group's, so Home placement on store cannot reclaim focus.
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      activeGroupId: split.newGroupId,
      tabGroups: groups,
      tabGroupLayout: split.layout,
      tabs: cleared.tabs
    })
    this.persistHeadlessTabGroups(worktreeId, groups, split.layout, cleared.clusterByTabId)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return { moved: true }
  }

  // Move a tab into an existing group on a headless serve (non-split drop).
  protected moveHeadlessMobileSessionTabToGroup(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Extract<RuntimeMobileSessionTabMove, { kind: 'move-to-group' }>
  ): RuntimeMobileSessionTabMoveResult {
    const hostTabId = this.resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    this.requireHeadlessTargetGroup(snapshot, move.targetGroupId)
    const moved = buildHeadlessTabGroupMove({
      groups: snapshot.tabGroups ?? [],
      layout: snapshot.tabGroupLayout,
      tabId: hostTabId,
      targetGroupId: move.targetGroupId,
      index: move.index
    })
    if (!moved) {
      // Same-group drop is a renderer no-op; mirror that.
      return { moved: true }
    }
    const layout = moved.layout ?? { type: 'leaf' as const, groupId: move.targetGroupId }
    const groups = withSelectedTabs(snapshot.tabGroups ?? [], moved.groups, hostTabId)
    // A cross-pane move leaves the tab's cluster; dropping inside a run is a desktop-only result.
    const cleared = clearSnapshotTabCluster(snapshot, hostTabId)
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      activeGroupId: move.targetGroupId,
      tabGroups: groups,
      tabGroupLayout: layout,
      tabs: cleared.tabs
    })
    this.persistHeadlessTabGroups(worktreeId, groups, layout, cleared.clusterByTabId)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return { moved: true }
  }

  // Builders return null for missing targets and legitimate no-ops; only no-ops succeed.
  protected requireHeadlessTargetGroup(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    targetGroupId: string
  ): RuntimeMobileSessionTabGroup {
    const targetGroup = this.toMobileSessionTabsResult(snapshot).tabGroups?.find(
      (group) => group.id === targetGroupId
    )
    if (!targetGroup) {
      throw new Error('target_group_not_found')
    }
    return targetGroup
  }

  // Persist headless groups across rebuilds; obsolete when group moves become layout commands.
  protected persistHeadlessTabGroups(
    worktreeId: string,
    groups: readonly RuntimeMobileSessionTabGroup[],
    layout: TabGroupLayoutNode | null | undefined,
    clusterByTabId?: ReadonlyMap<string, TabCluster>
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const groupIdByTabId = new Map(
      groups.flatMap((group) => group.tabOrder.map((tabId) => [tabId, group.id] as const))
    )
    const entries = session.unifiedTabs?.[worktreeId]
    // The Store orders the rows by these groups on write.
    this.setWorkspaceSessionForWorktree(worktreeId, {
      ...session,
      ...(entries
        ? {
            unifiedTabs: {
              ...session.unifiedTabs,
              [worktreeId]: entries.map((entry) => {
                const next = {
                  ...entry,
                  groupId: groupIdByTabId.get(entry.id) ?? entry.groupId
                }
                if (!clusterByTabId) {
                  return next
                }
                const cluster = clusterByTabId.get(entry.id) ?? clusterByTabId.get(entry.entityId)
                if (cluster) {
                  return { ...next, cluster }
                }
                if (next.cluster === undefined) {
                  return next
                }
                const cleared = { ...next }
                delete cleared.cluster
                return cleared
              })
            }
          }
        : {}),
      tabGroups: {
        ...session.tabGroups,
        [worktreeId]: groups.map((group) => ({
          id: group.id,
          worktreeId,
          activeTabId: group.activeTabId,
          tabOrder: [...group.tabOrder],
          ...(group.recentTabIds ? { recentTabIds: [...group.recentTabIds] } : {})
        }))
      },
      ...(layout ? { tabGroupLayouts: { ...session.tabGroupLayouts, [worktreeId]: layout } } : {})
    })
  }
}
