import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findTabAndWorktree, findTabByEntityInGroup } from './tab-group-state'
import { pushRecentTabId, sanitizeRecentTabIds } from './tab-selection-history'
import { selectActiveTabForWorktree } from './active-tab-selection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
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
): ActivationState {
  const tabId = tab.id
  const existingGroups = state.groupsByWorktree[worktreeId] ?? []
  let groupsChanged = !Object.hasOwn(state.groupsByWorktree, worktreeId)
  const nextGroups = existingGroups.map((group) => {
    if (group.id !== tab.groupId) {
      return group
    }
    const nextRecentTabIds = pushRecentTabId(
      sanitizeRecentTabIds(group.recentTabIds, group.tabOrder),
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
    unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
      [
        worktreeId,
        (state.unifiedTabsByWorktree[worktreeId] ?? []).map((item) =>
          item.id === tabId
            ? {
                ...withPreviewOnActivation(item, opts?.preservePreview === true, endsPreview),
                ...(opts?.recordFocus === false ? {} : { lastFocusedAt: Date.now() })
              }
            : item
        )
      ]
    ]),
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
          return state
        }
        const { tab, worktreeId } = found
        if (ORCA_LAYOUT_OWNER_IS_MAIN && tab.isPreview && !opts?.preservePreview) {
          promoted.push(tab)
        }
        return tabActivationPatch(state, tab, worktreeId, opts, endsPreviewHere(state, worktreeId))
      })
      // Switch point: main makes the activated preview permanent; its frame clears the flag.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
    }
  }
}
