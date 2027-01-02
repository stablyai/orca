import { normalizeMobileSessionTabSelection } from './mobile-session-tab-selection'
import type { SavedHeadlessTabs } from './saved-headless-tabs'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  buildHeadlessTabGroupMove,
  buildHeadlessTabGroupSplit
} from '#shared/workspace-layout/tab-groups/tab-group-moves'
import { balanceChangedGroupRuns } from '#shared/workspace-layout/tab-groups/tab-group-balance'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { randomUUID } from 'node:crypto'
import { withSelectedTabs } from './headless-tab-group-selection'
import { clearAppendToGroup } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import {
  resolveMobileSessionHostTabId,
  type RuntimeMobileSessionTabOrder
} from './mobile-session-tab-order'

type HeadlessTabMovesHost = {
  /** The groups clients see, without tabs hidden from them. */
  publicGroupsOf(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): readonly RuntimeMobileSessionTabGroup[] | undefined
  publish(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  shouldEqualizeSplits(): boolean
}

/** Moves tabs between and within groups on a host whose layout no window owns. */
export class HeadlessTabMoves {
  constructor(
    private readonly savedTabs: SavedHeadlessTabs,
    private readonly tabOrder: RuntimeMobileSessionTabOrder,
    private readonly host: HeadlessTabMovesHost
  ) {}

  move(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: RuntimeMobileSessionTabMove
  ): RuntimeMobileSessionTabMoveResult {
    if (move.kind === 'split') {
      return this.splitGroup(worktreeId, snapshot, move)
    }
    if (move.kind === 'move-to-group') {
      return this.moveToGroup(worktreeId, snapshot, move)
    }
    if (move.kind !== 'reorder') {
      throw new Error('renderer_unavailable')
    }
    const { hostTabId, targetGroup } = this.requireGroupedTarget(snapshot, move)
    const tabOrder = this.tabOrder.normalize(snapshot, targetGroup, move.tabOrder)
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
    this.savedTabs.setGroups(worktreeId, nextGroups, snapshot.tabGroupLayout)
    this.host.publish(worktreeId, nextSnapshot)
    return { moved: true }
  }

  // Persist headless split groups or snapshot rebuilds coalesce them back into one.
  private splitGroup(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Extract<RuntimeMobileSessionTabMove, { kind: 'split' }>
  ): RuntimeMobileSessionTabMoveResult {
    const { hostTabId } = this.requireGroupedTarget(snapshot, move)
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
    const layout = this.balanced(
      snapshot.tabGroupLayout ?? { type: 'leaf', groupId: move.targetGroupId },
      split.layout
    )
    // Top-level selection follows the new group's, so Home placement on store cannot reclaim focus.
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = normalizeMobileSessionTabSelection({
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      activeGroupId: split.newGroupId,
      tabGroups: groups,
      tabGroupLayout: layout,
      tabs: clearAppendToGroup(snapshot.tabs, () => new Set([hostTabId]))
    })
    this.savedTabs.setGroups(worktreeId, groups, layout)
    this.host.publish(worktreeId, nextSnapshot)
    return { moved: true }
  }

  // Move a tab into an existing group on a headless serve (non-split drop).
  private moveToGroup(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Extract<RuntimeMobileSessionTabMove, { kind: 'move-to-group' }>
  ): RuntimeMobileSessionTabMoveResult {
    const { hostTabId } = this.requireGroupedTarget(snapshot, move)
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
    const layout = this.balanced(
      snapshot.tabGroupLayout,
      moved.layout ?? { type: 'leaf', groupId: move.targetGroupId }
    )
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
    this.savedTabs.setGroups(worktreeId, groups, layout)
    this.host.publish(worktreeId, nextSnapshot)
    return { moved: true }
  }

  private balanced(
    before: TabGroupLayoutNode | null | undefined,
    after: TabGroupLayoutNode
  ): TabGroupLayoutNode {
    return this.host.shouldEqualizeSplits() ? balanceChangedGroupRuns(before, after) : after
  }

  // Verify tab and target against sanitized groups so ungrouped or unlisted tabs never no-op as moved.
  requireGroupedTarget(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    move: Pick<RuntimeMobileSessionTabMove, 'tabId' | 'targetGroupId'>
  ): { hostTabId: string; targetGroup: RuntimeMobileSessionTabGroup } {
    const hostTabId = resolveMobileSessionHostTabId(snapshot, move.tabId)
    if (!hostTabId) {
      throw new Error('tab_not_found')
    }
    const publicGroups = this.host.publicGroupsOf(snapshot)
    if (!publicGroups?.some((group) => group.tabOrder.includes(hostTabId))) {
      throw new Error('tab_not_found')
    }
    const targetGroup = publicGroups.find((group) => group.id === move.targetGroupId)
    if (!targetGroup) {
      throw new Error('target_group_not_found')
    }
    return { hostTabId, targetGroup }
  }
}
