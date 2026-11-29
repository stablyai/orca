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
  function drawTabPinnedInStore(
    tabId: string,
    isPinned: boolean,
    options?: { endPreview?: boolean }
  ): void {
    set((state) => {
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return state
      }
      const { tab, worktreeId } = found
      // Switch point: main makes a pinned preview permanent; its frame clears the flag.
      const shouldEndPreview =
        isPinned && options?.endPreview !== false && endsPreviewHere(state, worktreeId)
      const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((candidate) =>
        candidate.id !== tabId
          ? candidate
          : shouldEndPreview
            ? withPreviewEnded({ ...candidate, isPinned })
            : { ...candidate, isPinned }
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
        ...patchTerminalTabRow(state.tabsByWorktree, tabId, { isPinned }),
        groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
          [worktreeId, updateGroup(groups, { ...group, tabOrder })]
        ])
      }
    })
  }

  function pinTabHere(tabId: string): void {
    const before = findTabAndWorktree(get().unifiedTabsByWorktree, tabId)?.tab
    drawTabPinnedInStore(tabId, true)
    mirrorTabPinnedToHost(get(), tabId, true)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && before?.isPreview) {
      promotePreviewTabsThroughLayoutOwner(get(), set, [before])
    }
  }

  function unpinTabHere(tabId: string): void {
    drawTabPinnedInStore(tabId, false)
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
        // setTabProps does not end a preview on local or server main; keep preview state until promotion/frame.
        drawAhead: () => drawTabPinnedInStore(tabId, isPinned, { endPreview: false }),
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
