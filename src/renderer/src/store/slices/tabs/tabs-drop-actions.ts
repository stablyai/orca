import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabsSlice } from './tabs-slice-contract'
import { isPaneColumnSplitDropNoOp } from '../../../../../shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import {
  buildSplitNode,
  removeGroupLayoutLeaf,
  replaceLeaf
} from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { balanceChangedGroupRuns } from '#shared/workspace-layout/tab-groups/tab-group-balance'
import { buildActiveSurfacePatch } from './tabs-surface'
import { findGroupAndWorktree, findGroupForTab, findTabAndWorktree } from './tab-group-state'
import {
  pickNextActiveTab,
  recordRecentTabActivation,
  sanitizeRecentTabIds
} from './tab-selection-history'
import { dedupeTabOrder } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createTabsDropActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TabsSlice, 'dropUnifiedTab'> {
  return {
    dropUnifiedTab: (tabId, target) => {
      let moved = false
      set((state) => {
        const scope = target.worktreeId
        const tabs = state.unifiedTabsByWorktree
        const groups = state.groupsByWorktree
        const foundTab = findTabAndWorktree(
          scope === undefined ? tabs : { [scope]: tabs[scope] ?? [] },
          tabId
        )
        const foundTarget = findGroupAndWorktree(
          scope === undefined ? groups : { [scope]: groups[scope] ?? [] },
          target.groupId
        )
        if (!foundTab || !foundTarget || foundTab.worktreeId !== foundTarget.worktreeId) {
          return state
        }

        const { tab, worktreeId } = foundTab
        const sourceGroup = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
        const targetGroup = foundTarget.group
        if (!sourceGroup) {
          return state
        }

        const isSplitDrop = Boolean(target.splitDirection)
        if (!isSplitDrop && tab.groupId === target.groupId) {
          return state
        }
        const layout = state.layoutByWorktree[worktreeId]
        if (
          isSplitDrop &&
          isPaneColumnSplitDropNoOp({
            sourceGroupId: sourceGroup.id,
            targetGroupId: target.groupId,
            splitDirection: target.splitDirection!,
            sourceTabCount: sourceGroup.tabOrder.length,
            layout
          })
        ) {
          // Why: dropping a group's last tab on its own/sibling matching edge only makes a transient column that immediately collapses.
          return state
        }

        moved = true

        let nextGroups = state.groupsByWorktree[worktreeId] ?? []
        // Pending write to this worktree's layout entry; null deletes it.
        let nextLayout: TabGroupLayoutNode | null | undefined
        let resolvedTargetGroupId = target.groupId

        if (target.splitDirection) {
          const newGroupId = createBrowserUuid()
          const newGroup: TabGroup = {
            id: newGroupId,
            worktreeId,
            activeTabId: null, // Placeholder; properly set in the nextGroups.map() below
            tabOrder: []
          }
          const currentLayout =
            state.layoutByWorktree[worktreeId] ??
            ({ type: 'leaf', groupId: target.groupId } as const)
          const replacement = buildSplitNode(
            target.groupId,
            newGroupId,
            target.splitDirection === 'left' || target.splitDirection === 'right'
              ? 'horizontal'
              : 'vertical',
            target.splitDirection === 'left' || target.splitDirection === 'up' ? 'first' : 'second'
          )

          resolvedTargetGroupId = newGroupId
          nextGroups = [...nextGroups, newGroup]
          nextLayout = replaceLeaf(currentLayout, target.groupId, replacement)
        }

        const dedupedSourceGroupOrder = dedupeTabOrder(sourceGroup.tabOrder)
        const sourceOrder = dedupeTabOrder(dedupedSourceGroupOrder.filter((id) => id !== tabId))
        const destinationGroup =
          nextGroups.find((group) => group.id === resolvedTargetGroupId) ?? targetGroup
        // Why: target order may already hold this tab id (racey write / same-group split); dedupe first or React hits a duplicate key.
        const targetOrder = dedupeTabOrder(destinationGroup.tabOrder.filter((id) => id !== tabId))
        const targetIndex = Math.max(
          0,
          Math.min(target.index ?? targetOrder.length, targetOrder.length)
        )
        targetOrder.splice(targetIndex, 0, tabId)

        const sourceRecentTabIds = sanitizeRecentTabIds(
          (sourceGroup.recentTabIds ?? []).filter((id) => id !== tabId),
          sourceOrder
        )
        nextGroups = nextGroups.map((group) => {
          if (group.id === sourceGroup.id) {
            return {
              ...group,
              activeTabId:
                group.activeTabId === tabId
                  ? // Why: same MRU-aware fallback as moveUnifiedTabToGroup — the drag keeps the user on their previously-active tab.
                    pickNextActiveTab(
                      dedupedSourceGroupOrder,
                      sourceGroup.recentTabIds,
                      tabId,
                      state.unifiedTabsByWorktree[worktreeId]
                    )
                  : group.activeTabId,
              tabOrder: sourceOrder,
              recentTabIds: sourceRecentTabIds
            }
          }
          if (group.id === resolvedTargetGroupId) {
            return {
              ...group,
              activeTabId: tabId,
              tabOrder: targetOrder,
              recentTabIds: recordRecentTabActivation(
                group.recentTabIds,
                targetOrder,
                group.activeTabId,
                tabId
              )
            }
          }
          return group
        })

        if (sourceOrder.length === 0) {
          nextGroups = nextGroups.filter((group) => group.id !== sourceGroup.id)
          const currentLayout =
            nextLayout === undefined ? state.layoutByWorktree[worktreeId] : nextLayout
          if (currentLayout) {
            nextLayout = removeGroupLayoutLeaf(currentLayout, sourceGroup.id)
          }
        }

        if (state.settings?.terminalEqualizeSplits !== false) {
          nextLayout = balanceChangedGroupRuns(
            state.layoutByWorktree[worktreeId] ?? { type: 'leaf', groupId: target.groupId },
            nextLayout
          )
        }
        const nextLayoutByWorktree =
          nextLayout === undefined
            ? state.layoutByWorktree
            : replaceRecordEntries(state.layoutByWorktree, [[worktreeId, nextLayout]])
        // Why: the dropped tab is the target's active tab, so the target takes focus even when the emptied source's layout sibling is another group.
        const nextActiveGroupIdByWorktree = replaceRecordEntries(state.activeGroupIdByWorktree, [
          [worktreeId, resolvedTargetGroupId]
        ])
        const nextUnifiedTabsByWorktree = replaceTabBuckets(state.unifiedTabsByWorktree, [
          [
            worktreeId,
            (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) =>
              candidate.id === tabId ? { ...candidate, groupId: resolvedTargetGroupId } : candidate
            )
          ]
        ])
        const nextGroupsByWorktree = replaceRecordEntries(state.groupsByWorktree, [
          [worktreeId, nextGroups]
        ])

        return {
          unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
          groupsByWorktree: nextGroupsByWorktree,
          layoutByWorktree: nextLayoutByWorktree,
          activeGroupIdByWorktree: nextActiveGroupIdByWorktree,
          ...(state.activeWorktreeId === worktreeId
            ? buildActiveSurfacePatch(
                {
                  ...state,
                  unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
                  groupsByWorktree: nextGroupsByWorktree,
                  layoutByWorktree: nextLayoutByWorktree,
                  activeGroupIdByWorktree: nextActiveGroupIdByWorktree
                },
                worktreeId,
                resolvedTargetGroupId
              )
            : {})
        }
      })
      if (moved) {
        get().recordFeatureInteraction?.('terminal-tabs')
        get().recordFeatureInteraction?.('tab-splits')
      }
      return moved
    }
  }
}
