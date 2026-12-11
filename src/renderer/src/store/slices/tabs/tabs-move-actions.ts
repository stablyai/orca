import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { collapseWorktreeGroupLayoutAmong } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { buildActiveSurfacePatch } from './tabs-surface'
import { findGroupAndWorktree, findGroupForTab, findTabAndWorktree } from './tab-group-state'
import { pickNextActiveTab, pushRecentTabId, sanitizeRecentTabIds } from './tab-selection-history'
import { dedupeTabOrder } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'
import { removesEmptiedGroup } from '../../../../../shared/floating-tab-group'

export function createTabsMoveActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'moveUnifiedTabToGroup'> {
  return {
    moveUnifiedTabToGroup: (tabId, targetGroupId, opts) => {
      let moved = false
      set((state) => {
        const foundTab = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
        const foundTarget = findGroupAndWorktree(state.groupsByWorktree, targetGroupId)
        if (!foundTab || !foundTarget || foundTab.worktreeId !== foundTarget.worktreeId) {
          return state
        }
        const { tab, worktreeId } = foundTab
        if (tab.groupId === targetGroupId) {
          return state
        }
        const sourceGroup = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
        const targetGroup = foundTarget.group
        // Only the floating panel's own move actions carry a tab across its boundary.
        const crossesPanel = Boolean(sourceGroup?.floating) !== Boolean(targetGroup.floating)
        if (!sourceGroup || (crossesPanel && !opts?.acrossFloatingPanel)) {
          return state
        }
        // The floating group is never the active one; activating its tab is the panel's job.
        const activate = opts?.activate === true && !targetGroup.floating
        moved = true

        const dedupedSourceGroupOrder = dedupeTabOrder(sourceGroup.tabOrder)
        const sourceOrder = dedupeTabOrder(dedupedSourceGroupOrder.filter((id) => id !== tabId))
        // Stale target orders may already contain tabId; dedupe to prevent duplicate React keys (also guarded in dropUnifiedTab).
        const targetOrder = dedupeTabOrder(targetGroup.tabOrder.filter((id) => id !== tabId))
        const targetIndex = Math.max(
          0,
          Math.min(opts?.index ?? targetOrder.length, targetOrder.length)
        )
        targetOrder.splice(targetIndex, 0, tabId)
        let nextActiveGroupId = activate ? targetGroupId : state.activeGroupIdByWorktree[worktreeId]
        const sourceRecentTabIds = sanitizeRecentTabIds(
          (sourceGroup.recentTabIds ?? []).filter((id) => id !== tabId),
          sourceOrder
        )
        const nextGroups = (state.groupsByWorktree[worktreeId] ?? []).map((group) => {
          if (group.id === sourceGroup.id) {
            return {
              ...group,
              activeTabId:
                group.activeTabId === tabId
                  ? // Why: keep MRU-aware selection so the user lands on their previously-focused tab, not a visual neighbor.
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
          if (group.id === targetGroupId) {
            const sanitizedTargetRecent = sanitizeRecentTabIds(group.recentTabIds, targetOrder)
            return {
              ...group,
              activeTabId: activate ? tabId : group.activeTabId,
              tabOrder: targetOrder,
              recentTabIds: activate
                ? pushRecentTabId(sanitizedTargetRecent, tabId)
                : sanitizedTargetRecent
            }
          }
          return group
        })
        let nextLayoutByWorktree = state.layoutByWorktree
        let filteredGroups = nextGroups
        const currentLayout = state.layoutByWorktree[worktreeId]
        if (sourceOrder.length === 0 && removesEmptiedGroup(sourceGroup, nextGroups)) {
          filteredGroups = nextGroups.filter((group) => group.id !== sourceGroup.id)
          if (currentLayout) {
            const collapsed = collapseWorktreeGroupLayoutAmong(
              currentLayout,
              nextActiveGroupId,
              sourceGroup.id,
              nextGroups,
              targetGroupId
            )
            nextLayoutByWorktree = replaceRecordEntries(state.layoutByWorktree, [
              [worktreeId, collapsed.layout]
            ])
            nextActiveGroupId = collapsed.activeGroupId
          }
        }
        const nextActiveGroupIdByWorktreeResolved = replaceRecordEntries(
          state.activeGroupIdByWorktree,
          [[worktreeId, nextActiveGroupId]]
        )
        const nextGroupsByWorktree = replaceRecordEntries(state.groupsByWorktree, [
          [worktreeId, filteredGroups]
        ])
        const nextUnifiedTabsByWorktree = replaceTabBuckets(state.unifiedTabsByWorktree, [
          [
            worktreeId,
            (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) =>
              candidate.id === tabId ? { ...candidate, groupId: targetGroupId } : candidate
            )
          ]
        ])
        return {
          unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
          groupsByWorktree: nextGroupsByWorktree,
          layoutByWorktree: nextLayoutByWorktree,
          activeGroupIdByWorktree: nextActiveGroupIdByWorktreeResolved,
          ...(state.activeWorktreeId === worktreeId
            ? buildActiveSurfacePatch(
                {
                  ...state,
                  unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
                  groupsByWorktree: nextGroupsByWorktree,
                  layoutByWorktree: nextLayoutByWorktree,
                  activeGroupIdByWorktree: nextActiveGroupIdByWorktreeResolved
                },
                worktreeId,
                nextActiveGroupIdByWorktreeResolved[worktreeId] ?? null
              )
            : {})
        }
      })
      if (moved && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('tab-splits')
      }
      return moved
    }
  }
}
