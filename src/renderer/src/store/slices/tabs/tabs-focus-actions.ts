import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findTabAndWorktree, findTabByEntityInGroup } from './tab-group-state'
import {
  pushRecentTabId,
  recordRecentTabActivation,
  sanitizeRecentTabIds
} from './tab-selection-history'
import { selectActiveTabForWorktree } from './active-tab-selection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  clearCreatedTabSelectionsForWorktree,
  expectCreatedTabSelection,
  hasPendingCreatedTabSelection,
  pendingCreatedTab
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { focusedTabSelectionKey } from './focused-tab-selection-key'
import { withPreviewEnded } from './tab-preview-flag'
import { endsPreviewHere, promotePreviewTabsThroughLayoutOwner } from './preview-tab-promotion'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

/** Activation ends a preview unless it preserves it; main's frame ends one main owns. */
function withPreviewOnActivation(tab: Tab, preservePreview: boolean, endsHere: boolean): Tab {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { ...tab, isPreview: preservePreview ? tab.isPreview : false }
  }
  return preservePreview || !endsHere ? tab : withPreviewEnded(tab)
}

type ActivationState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'activeGroupIdByWorktree'
>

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
    groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
      [
        worktreeId,
        (state.groupsByWorktree[worktreeId] ?? []).map((group) =>
          group.id === tab.groupId
            ? {
                ...group,
                activeTabId: tabId,
                // Track MRU for close-time selection, pruning removed IDs.
                recentTabIds: ORCA_LAYOUT_OWNER_IS_MAIN
                  ? recordRecentTabActivation(
                      group.recentTabIds,
                      group.tabOrder,
                      group.activeTabId,
                      tabId
                    )
                  : pushRecentTabId(sanitizeRecentTabIds(group.recentTabIds, group.tabOrder), tabId)
              }
            : group
        )
      ]
    ]),
    activeGroupIdByWorktree: replaceRecordEntries(state.activeGroupIdByWorktree, [
      [worktreeId, tab.groupId]
    ])
  }
}

export function createTabsFocusActions(
  _set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'getTab' | 'getActiveTab' | 'findTabForEntityInGroup' | 'activateTab'> {
  const set = _set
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
          if (ORCA_LAYOUT_OWNER_IS_MAIN) {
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
          }
          return state
        }
        const { tab, worktreeId } = found
        outcome.activated = { worktreeId, tabId: tab.id }
        if (ORCA_LAYOUT_OWNER_IS_MAIN && tab.isPreview && !opts?.preservePreview) {
          promoted.push(tab)
        }
        return tabActivationPatch(state, tab, worktreeId, opts, endsPreviewHere(state, worktreeId))
      })
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        if (outcome.activated) {
          clearCreatedTabSelectionsForWorktree(
            outcome.activated.worktreeId,
            outcome.activated.tabId
          )
        } else if (outcome.pendingActivate) {
          expectCreatedTabSelection(outcome.pendingActivate)
        }
      }
      // Switch point: main makes the activated preview permanent; its frame clears the flag.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
    }
  }
}
