import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findTabAndWorktree, patchTab, updateGroup } from './tab-group-state'
import {
  applyTabOrderSortValues,
  dedupeTabOrder,
  partitionPinnedTabOrder,
  reorderProjectedTabOrder
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import {
  normalizeTabClusterRuns,
  withoutTabCluster
} from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import { mirrorTabPinnedToHost, patchTerminalTabRow } from './tabs-host-mirroring'
import { recordTabOrderInLayoutOwner } from './tab-order-layout-owner'
import { withPreviewEnded } from './tab-preview-flag'
import { endsPreviewHere, promotePreviewTabsThroughLayoutOwner } from './preview-tab-promotion'
import { createTabsViewModeActions } from './tabs-view-mode-actions'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
// oxfmt-ignore
import { replaceRecordEntries, replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'

function sameTabOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export function createTabsLabelActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<
  TabsSlice,
  | 'reorderUnifiedTabs'
  | 'setTabLabel'
  | 'setTabViewMode'
  | 'toggleTabViewMode'
  | 'setTabCustomLabel'
  | 'setUnifiedTabColor'
  | 'pinTab'
  | 'unpinTab'
> {
  return {
    ...createTabsViewModeActions(set, get),
    reorderUnifiedTabs: (groupId, tabIds, opts) => {
      let reordered = false
      const changes: { worktreeId: string; from: string[]; to: string[] }[] = []
      set((state) => {
        for (const [worktreeId, groups] of Object.entries(state.groupsByWorktree)) {
          const group = groups.find((candidate) => candidate.id === groupId)
          if (!group) {
            continue
          }
          // Projected orders own placement; only complete local orders own membership.
          const requestedOrder = opts?.projectedMoveTabId
            ? reorderProjectedTabOrder(group.tabOrder, tabIds, opts.projectedMoveTabId)
            : dedupeTabOrder(tabIds)
          // Main repairs moveTab the same way: a dragged tab joins the run it lands in or leaves one.
          const normalized = normalizeTabClusterRuns(
            requestedOrder,
            state.unifiedTabsByWorktree[worktreeId] ?? [],
            opts?.movedTabId
          )
          const nextTabOrder = requestedOrder
          if (!normalized.changed && sameTabOrder(nextTabOrder, group.tabOrder)) {
            return state
          }
          reordered = true
          changes.push({ worktreeId, from: group.tabOrder, to: nextTabOrder })
          const orderMap = new Map(nextTabOrder.map((id, index) => [id, index]))
          return {
            groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
              [worktreeId, updateGroup(groups, { ...group, tabOrder: nextTabOrder })]
            ]),
            unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
              [
                worktreeId,
                normalized.tabs.map((tab) => {
                  const sortOrder = orderMap.get(tab.id)
                  return sortOrder === undefined ? tab : { ...tab, sortOrder }
                })
              ]
            ])
          }
        }
        return state
      })
      // Switch point: main takes the window's new order unless the caller already asked it.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && !opts?.layoutOwnerHandled) {
        for (const change of changes) {
          recordTabOrderInLayoutOwner(get(), groupId, change)
        }
      }
      if (reordered && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    setTabLabel: (tabId, label) => {
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { label }) ?? state)
    },

    setTabCustomLabel: (tabId, label, opts) => {
      const exists = get().getTab(tabId) !== null
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { customLabel: label }) ?? state)
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    setUnifiedTabColor: (tabId, color, opts) => {
      const exists = get().getTab(tabId) !== null
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { color }) ?? state)
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    pinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      const before = findTabAndWorktree(get().unifiedTabsByWorktree, tabId)?.tab
      set((state) => {
        const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
        if (!found) {
          return state
        }
        const { tab, worktreeId } = found
        // Switch point: main makes a pinned preview permanent; its frame clears the flag.
        const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) => {
          if (candidate.id !== tabId) {
            return candidate
          }
          const pinned = endsPreviewHere(state, worktreeId)
            ? withPreviewEnded({ ...candidate, isPinned: true })
            : { ...candidate, isPinned: true }
          // Pinned tabs never belong to a cluster.
          return withoutTabCluster(pinned)
        })
        const groups = state.groupsByWorktree[worktreeId] ?? []
        const group = groups.find((candidate) => candidate.id === tab.groupId)
        if (!group) {
          return {
            unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
              [worktreeId, tabs]
            ])
          }
        }
        const tabOrder = partitionPinnedTabOrder(group.tabOrder, tabs, tabId)
        return {
          unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
            [worktreeId, applyTabOrderSortValues(tabs, tabOrder)]
          ]),
          // Reconciliation derives pin from terminal rows; mirror it there or host echoes unpin during the round trip.
          ...patchTerminalTabRow(state.tabsByWorktree, tabId, { isPinned: true }),
          groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
            [worktreeId, updateGroup(groups, { ...group, tabOrder })]
          ])
        }
      })
      mirrorTabPinnedToHost(get(), tabId, true)
      if (ORCA_LAYOUT_OWNER_IS_MAIN && before?.isPreview) {
        promotePreviewTabsThroughLayoutOwner(get(), set, [before])
      }
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    unpinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      set((state) => {
        const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
        if (!found) {
          return state
        }
        const { tab, worktreeId } = found
        const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) =>
          candidate.id === tabId ? { ...candidate, isPinned: false } : candidate
        )
        const groups = state.groupsByWorktree[worktreeId] ?? []
        const group = groups.find((candidate) => candidate.id === tab.groupId)
        if (!group) {
          return {
            unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
              [worktreeId, tabs]
            ])
          }
        }
        const tabOrder = partitionPinnedTabOrder(group.tabOrder, tabs, tabId)
        return {
          unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
            [worktreeId, applyTabOrderSortValues(tabs, tabOrder)]
          ]),
          ...patchTerminalTabRow(state.tabsByWorktree, tabId, { isPinned: false }),
          groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
            [worktreeId, updateGroup(groups, { ...group, tabOrder })]
          ])
        }
      })
      mirrorTabPinnedToHost(get(), tabId, false)
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    }
  }
}
