import { normalizeMobileSessionTabSelection } from './mobile-session-tab-selection'
import { RuntimeHeadlessTabProperties } from './headless-tab-properties'
import type { AiVaultSessionOpenTab } from '../../../shared/ai-vault-types'
import { resolveOpenTabForSessionId } from '../workspaces/workspace-session-open-tab-resolution'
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
import { clearAppendToGroup } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { savedTabGroupsFromLive } from './headless-chat-tab-group-ids'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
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
    const { hostTabId, targetGroup } = this.requireGroupedMobileSessionMoveTarget(snapshot, move)
    const tabOrder = this.normalizeMobileSessionTabOrder(snapshot, targetGroup, move.tabOrder)
    if (!tabOrder.includes(hostTabId)) {
      throw new Error('invalid_tab_order')
    }
    const orderIndexByParentTabId = new Map(tabOrder.map((tabId, index) => [tabId, index]))
    const nextTabs = [...snapshot.tabs].sort((a, b) => {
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
      tabs: clearAppendToGroup(nextTabs, () => new Set(tabOrder))
    })
    this.persistHeadlessTabGroups(worktreeId, nextGroups, snapshot.tabGroupLayout)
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
    const { hostTabId } = this.requireGroupedMobileSessionMoveTarget(snapshot, move)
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
    // Top-level selection follows the new group's, so Home placement on store cannot reclaim focus.
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      activeGroupId: split.newGroupId,
      tabGroups: groups,
      tabGroupLayout: split.layout,
      tabs: clearAppendToGroup(snapshot.tabs, () => new Set([hostTabId]))
    })
    this.persistHeadlessTabGroups(worktreeId, groups, split.layout)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return { moved: true }
  }

  // Move a tab into an existing group on a headless serve (non-split drop).
  protected moveHeadlessMobileSessionTabToGroup(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Extract<RuntimeMobileSessionTabMove, { kind: 'move-to-group' }>
  ): RuntimeMobileSessionTabMoveResult {
    const { hostTabId } = this.requireGroupedMobileSessionMoveTarget(snapshot, move)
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
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      activeGroupId: move.targetGroupId,
      tabGroups: groups,
      tabGroupLayout: layout,
      tabs: clearAppendToGroup(snapshot.tabs, () => new Set([hostTabId]))
    })
    this.persistHeadlessTabGroups(worktreeId, groups, layout)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
    return { moved: true }
  }

  // Verify tab and target against sanitized groups so ungrouped or unlisted tabs never no-op as moved.
  protected requireGroupedMobileSessionMoveTarget(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Pick<RuntimeMobileSessionTabMove, 'tabId' | 'targetGroupId'>
  ): { hostTabId: string; targetGroup: RuntimeMobileSessionTabGroup } {
    const hostTabId = this.resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    const publicGroups = this.toMobileSessionTabsResult(snapshot).tabGroups
    if (!publicGroups?.some((group) => group.tabOrder.includes(hostTabId))) {
      throw new Error('tab_not_found')
    }
    const targetGroup = publicGroups.find((group) => group.id === move.targetGroupId)
    if (!targetGroup) {
      throw new Error('target_group_not_found')
    }
    return { hostTabId, targetGroup }
  }

  // Persist headless groups across rebuilds; obsolete when group moves become layout commands.
  protected persistHeadlessTabGroups(
    worktreeId: string,
    groups: readonly RuntimeMobileSessionTabGroup[],
    layout: TabGroupLayoutNode | null | undefined
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const entries = session.unifiedTabs?.[worktreeId]
    const savedGroups = savedTabGroupsFromLive(worktreeId, groups, entries)
    const groupIdByTabId = new Map(
      savedGroups.flatMap((group) => group.tabOrder.map((tabId) => [tabId, group.id] as const))
    )
    const sortOrderByTabId = new Map(
      savedGroups.flatMap((group) => group.tabOrder.map((tabId, index) => [tabId, index] as const))
    )
    // The Store orders the rows by these groups on write.
    this.setWorkspaceSessionForWorktree(worktreeId, {
      ...session,
      ...(entries
        ? {
            unifiedTabs: {
              ...session.unifiedTabs,
              [worktreeId]: entries.map((entry) => ({
                ...entry,
                groupId: groupIdByTabId.get(entry.id) ?? entry.groupId,
                sortOrder: sortOrderByTabId.get(entry.id) ?? entry.sortOrder
              }))
            }
          }
        : {}),
      tabGroups: {
        ...session.tabGroups,
        [worktreeId]: savedGroups
      },
      ...(layout ? { tabGroupLayouts: { ...session.tabGroupLayouts, [worktreeId]: layout } } : {})
    })
  }

  resolveOpenTabForSession(sessionId: string): AiVaultSessionOpenTab | null {
    if (!sessionId) {
      return null
    }
    return resolveOpenTabForSessionId({
      sessionId,
      mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
      leaves: this.leaves,
      tabs: this.tabs,
      ptysById: this.ptysById,
      statusRows:
        this.getAgentProviderSessionSnapshotFn?.() ?? this.getAgentStatusSnapshotFn?.() ?? [],
      session: this.store?.getWorkspaceSession?.()
    })
  }
}
