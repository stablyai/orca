import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findTabAndWorktree, updateGroup } from './tab-group-state'
import {
  applyTabOrderSortValues,
  partitionPinnedTabOrder
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { mirrorTabPinnedToHost, patchTerminalTabRow } from './tabs-host-mirroring'
import { sendTabChangeToLayoutOwner } from '../../terminals/tabs/presentation/tab-change-through-layout-owner'
import { withPreviewEnded } from './tab-preview-flag'
import { endsPreviewHere, promotePreviewTabsThroughLayoutOwner } from './preview-tab-promotion'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
// oxfmt-ignore
import { replaceRecordEntries, replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'

/** Pin and unpin for every caller: the tab menu, and placements that pin on their own. */
export function createTabPinActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'pinTab' | 'unpinTab'> {
  function pinTabHere(tabId: string): void {
    const before = findTabAndWorktree(get().unifiedTabsByWorktree, tabId)?.tab
    set((state) => {
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return state
      }
      const { tab, worktreeId } = found
      // Switch point: main makes a pinned preview permanent; its frame clears the flag.
      const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) =>
        candidate.id !== tabId
          ? candidate
          : endsPreviewHere(state, worktreeId)
            ? withPreviewEnded({ ...candidate, isPinned: true })
            : { ...candidate, isPinned: true }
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
  }

  function unpinTabHere(tabId: string): void {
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
  }

  /** Asks main to pin or unpin; a tab main does not own gets this window's change instead. */
  function sendPinned(tabId: string, isPinned: boolean): boolean {
    const state = get()
    const tab = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)?.tab
    return sendTabChangeToLayoutOwner(
      state,
      tab,
      (id) => ({ type: 'setTabProps', tabId: id, isPinned }),
      () => (isPinned ? pinTabHere(tabId) : unpinTabHere(tabId)),
      // File opens stay with the window, so it ends a pinned preview itself.
      {
        shown: () =>
          isPinned && tab?.isPreview && promotePreviewTabsThroughLayoutOwner(get(), set, [tab])
      }
    )
  }

  return {
    pinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      // Switch point: main pins its copy and its frame draws it, else this window's copy is all there is.
      if (!ORCA_LAYOUT_OWNER_IS_MAIN || opts?.layoutOwnerHandled || !sendPinned(tabId, true)) {
        pinTabHere(tabId)
      }
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    unpinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      if (!ORCA_LAYOUT_OWNER_IS_MAIN || opts?.layoutOwnerHandled || !sendPinned(tabId, false)) {
        unpinTabHere(tabId)
      }
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    }
  }
}
