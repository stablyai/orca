import type { TabsSlice } from './tabs-slice-contract'
import { findTabAndWorktree, updateGroup } from './tab-group-state'
import {
  applyTabOrderSortValues,
  partitionPinnedTabOrder
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { mirrorTabPinnedToHost, patchTerminalTabRow } from './tabs-host-mirroring'
import { sendTabChangeToLayoutOwner } from '../../terminals/tabs/presentation/tab-change-through-layout-owner'
import { withPreviewEnded } from './tab-preview-flag'
import { endsPreviewHere, promotePreviewTabsThroughLayoutOwner } from './preview-tab-promotion'
import { nextAutoPinUnpinnedSessionIdsForManualPinChange } from './worktree-chat-auto-pin-policy'
// oxfmt-ignore
import { replaceRecordEntries, replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'
import type { AppStoreGet, AppStoreSet } from '../../types'

/** Pin and unpin for every caller: the tab menu, and placements that pin on their own. */
export function createTabPinActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TabsSlice, 'pinTab' | 'unpinTab'> {
  function drawTabPinnedInStore(tabId: string, isPinned: boolean): void {
    set((state) => {
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return state
      }
      const { tab, worktreeId } = found
      // Main makes a pinned preview permanent; its frame clears the flag.
      const shouldEndPreview = isPinned && endsPreviewHere(state, worktreeId)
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
    if (before?.isPreview) {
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
        shown: () =>
          isPinned && tab?.isPreview && promotePreviewTabsThroughLayoutOwner(get(), set, [tab])
      }
    )
  }

  function recordManualPinOverrideIfNeeded(tabId: string, nextIsPinned: boolean): void {
    const stateBefore = get()
    const found = findTabAndWorktree(stateBefore.unifiedTabsByWorktree, tabId)
    if (!found) {
      return
    }
    const nextIds = nextAutoPinUnpinnedSessionIdsForManualPinChange(
      stateBefore,
      found.tab,
      nextIsPinned
    )
    if (nextIds === null) {
      return
    }
    // Update optimistically before unpinning so the auto-pin subscriber sees the opt-out synchronously.
    set((state) =>
      state.settings
        ? { settings: { ...state.settings, autoPinWorktreeChatUnpinnedSessionIds: nextIds } }
        : state
    )
    void get().updateSettings?.({ autoPinWorktreeChatUnpinnedSessionIds: nextIds })
  }

  return {
    pinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      if (opts?.recordInteraction !== false) {
        recordManualPinOverrideIfNeeded(tabId, true)
      }
      // Main pins its copy and its frame draws it, else this window's copy is all there is.
      if (opts?.layoutOwnerHandled || !sendPinned(tabId, true)) {
        pinTabHere(tabId)
      }
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    unpinTab: (tabId, opts) => {
      const exists = get().getTab(tabId) !== null
      if (opts?.recordInteraction !== false) {
        recordManualPinOverrideIfNeeded(tabId, false)
      }
      if (opts?.layoutOwnerHandled || !sendPinned(tabId, false)) {
        unpinTabHere(tabId)
      }
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    }
  }
}
