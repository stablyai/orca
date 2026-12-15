import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findTabAndWorktree, findTabByEntityInGroup } from './tab-group-state'
import { recordRecentTabActivation } from './tab-selection-history'
import { selectActiveTabForWorktree } from './active-tab-selection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import {
  clearCreatedTabSelectionsForWorktree,
  expectCreatedTabSelection,
  hasPendingCreatedTabSelection,
  pendingCreatedTab
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { focusedTabSelectionKey } from './focused-tab-selection-key'
import { withPreviewEnded } from './tab-preview-flag'
import { endsPreviewHere, promotePreviewTabsThroughLayoutOwner } from './preview-tab-promotion'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

/** Activation ends a preview unless it preserves it; main's frame ends one main owns. */
function withPreviewOnActivation(tab: Tab, preservePreview: boolean, endsHere: boolean): Tab {
  return preservePreview || !endsHere ? tab : withPreviewEnded(tab)
}

type ActivationState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'activeGroupIdByWorktree'
>

function sameStringArray(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) {
    return false
  }
  for (let i = 0; i < b.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

/** The store update that makes `tab` its group's active tab and its group the active one;
 *  `endsPreview` is `endsPreviewHere` for the tab's workspace. */
export function tabActivationPatch(
  state: ActivationState,
  tab: Tab,
  worktreeId: string,
  opts: { preservePreview?: boolean; recordFocus?: boolean } | undefined,
  endsPreview: boolean
): Partial<ActivationState> {
  const tabId = tab.id
  const nextTab = withPreviewOnActivation(tab, opts?.preservePreview === true, endsPreview)
  const recordFocus = opts?.recordFocus !== false
  const updatesTabEntry = recordFocus || nextTab !== tab
  const existingGroups = state.groupsByWorktree[worktreeId] ?? []
  let groupsChanged = !Object.hasOwn(state.groupsByWorktree, worktreeId)
  const nextGroups = existingGroups.map((group) => {
    if (group.id !== tab.groupId) {
      return group
    }
    const nextRecentTabIds = recordRecentTabActivation(
      group.recentTabIds,
      group.tabOrder,
      group.activeTabId,
      tabId
    )
    if (group.activeTabId === tabId && sameStringArray(group.recentTabIds, nextRecentTabIds)) {
      return group
    }
    groupsChanged = true
    return {
      ...group,
      activeTabId: tabId,
      // Track MRU for close-time selection, pruning removed IDs.
      recentTabIds: nextRecentTabIds
    }
  })
  return {
    ...(updatesTabEntry
      ? {
          unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
            [
              worktreeId,
              (state.unifiedTabsByWorktree[worktreeId] ?? []).map((item) =>
                item.id === tabId
                  ? {
                      ...withPreviewOnActivation(item, opts?.preservePreview === true, endsPreview),
                      ...(recordFocus ? { lastFocusedAt: Date.now() } : {})
                    }
                  : item
              )
            ]
          ])
        }
      : {}),
    // Preserve group map references when this tab is already active in its group to avoid cascading re-renders.
    groupsByWorktree: groupsChanged
      ? replaceRecordEntries(state.groupsByWorktree, [[worktreeId, nextGroups]])
      : state.groupsByWorktree,
    activeGroupIdByWorktree:
      state.activeGroupIdByWorktree[worktreeId] === tab.groupId
        ? state.activeGroupIdByWorktree
        : replaceRecordEntries(state.activeGroupIdByWorktree, [[worktreeId, tab.groupId]])
  }
}

export function createTabsFocusActions(
  _set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'getTab' | 'getActiveTab' | 'findTabForEntityInGroup' | 'activateTab'> {
  const set = _set
  let lastFocusRecorded: { worktreeId: string; tabId: string; stampedAt: number } | null = null
  return {
    getTab: (tabId) => findTabAndWorktree(get().unifiedTabsByWorktree, tabId)?.tab ?? null,

    getActiveTab: (worktreeId) => selectActiveTabForWorktree(get(), worktreeId),

    findTabForEntityInGroup: (worktreeId, groupId, entityId, contentType) =>
      findTabByEntityInGroup(
        get().unifiedTabsByWorktree,
        worktreeId,
        groupId,
        entityId,
        contentType
      ),

    activateTab: (tabId, opts) => {
      const promoted: Tab[] = []
      const outcome: {
        activated: { worktreeId: string; tabId: string } | null
        pendingActivate: { worktreeId: string; tabId: string; selection: string } | null
      } = { activated: null, pendingActivate: null }
      set((state) => {
        const scopedWorktreeId = opts?.worktreeId
        let found: ReturnType<typeof findTabAndWorktree>
        if (scopedWorktreeId !== undefined) {
          const scopedTabs = Object.hasOwn(state.unifiedTabsByWorktree, scopedWorktreeId)
            ? state.unifiedTabsByWorktree[scopedWorktreeId]
            : []
          const scopedTab = scopedTabs.find((tab) => tab.id === tabId)
          found = scopedTab ? { tab: scopedTab, worktreeId: scopedWorktreeId } : null
        } else {
          found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
        }
        if (!found) {
          const pending = pendingCreatedTab(tabId)
          if (
            pending &&
            (scopedWorktreeId === undefined || pending.worktreeId === scopedWorktreeId) &&
            !hasPendingCreatedTabSelection(pending.tabId)
          ) {
            outcome.pendingActivate = {
              worktreeId: pending.worktreeId,
              tabId: pending.tabId,
              selection: focusedTabSelectionKey(state, pending.worktreeId)
            }
          }

          return state
        }
        const { tab, worktreeId } = found
        outcome.activated = { worktreeId, tabId: tab.id }
        const promotesPreview = Boolean(tab.isPreview && !opts?.preservePreview)
        if (promotesPreview) {
          promoted.push(tab)
        }
        const alreadyTopFocused =
          state.activeWorktreeId === worktreeId &&
          tab.lastFocusedAt !== undefined &&
          lastFocusRecorded?.worktreeId === worktreeId &&
          lastFocusRecorded.tabId === tab.id &&
          lastFocusRecorded.stampedAt === tab.lastFocusedAt &&
          state.activeGroupIdByWorktree[worktreeId] === tab.groupId &&
          (state.groupsByWorktree[worktreeId] ?? []).some(
            (group) => group.id === tab.groupId && group.activeTabId === tab.id
          )
        const effectiveOpts =
          alreadyTopFocused && !promotesPreview ? { ...opts, recordFocus: false } : opts
        const patch = tabActivationPatch(
          state,
          tab,
          worktreeId,
          effectiveOpts,
          endsPreviewHere(state, worktreeId)
        )
        if (effectiveOpts?.recordFocus !== false) {
          const stampedAt = patch.unifiedTabsByWorktree?.[worktreeId]?.find(
            (item) => item.id === tab.id
          )?.lastFocusedAt
          if (stampedAt !== undefined) {
            lastFocusRecorded = { worktreeId, tabId: tab.id, stampedAt }
          }
        }
        if (
          patch.unifiedTabsByWorktree === undefined &&
          patch.groupsByWorktree === state.groupsByWorktree &&
          patch.activeGroupIdByWorktree === state.activeGroupIdByWorktree
        ) {
          return state
        }
        return patch
      })

      if (outcome.activated) {
        clearCreatedTabSelectionsForWorktree(outcome.activated.worktreeId, outcome.activated.tabId)
        clearPendingFrameDrawnFollow(outcome.activated.worktreeId)
      } else if (outcome.pendingActivate) {
        expectCreatedTabSelection(outcome.pendingActivate)
        clearPendingFrameDrawnFollow(outcome.pendingActivate.worktreeId)
      }

      // Main makes the activated preview permanent; its frame clears the flag.
      if (promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
    }
  }
}
