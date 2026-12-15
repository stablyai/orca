import {
  afterPendingTabs,
  isPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { editorTabsRetirement } from '../editor/tabs/editor-tab-retirement'
import { editorTabWorkspace } from '../editor/tabs/workspace-editor-files'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findGroupForTab, findTabAndWorktree } from './tab-group-state'

export function createTabsBulkCloseActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'closeUnifiedTabs' | 'closeOtherTabs' | 'closeTabsToRight' | 'closeTabsToLeft'> {
  return {
    closeUnifiedTabs: (tabIds) => {
      const before = get()
      const selected = new Set(tabIds)
      const workspaceIds = new Set(
        tabIds.flatMap((id) => {
          const workspaceId = editorTabWorkspace(before.unifiedTabsByWorktree, id)
          return workspaceId ? [workspaceId] : []
        })
      )
      const tabs = [...workspaceIds].flatMap((id) =>
        (before.unifiedTabsByWorktree[id] ?? []).filter(
          (tab) => selected.has(tab.id) && !isTabClosePending(tab.id)
        )
      )
      for (const tab of tabs) {
        get().closeUnifiedTab(tab.id, { editorRetirementHandled: true })
      }
      // Tabs closed here retire (and tell a mirrored host) now, as when none waits on main: a
      // server tab closing on its layout beside them must not hold their host close until its frame
      // redrew them (#68892). Retirement reads `before`, so building it after the closes is the same.
      const waiting: typeof tabs = []
      const immediate: typeof tabs = []
      for (const tab of tabs) {
        const batch = isPendingTab(tab.id) ? waiting : immediate
        batch.push(tab)
      }
      if (immediate.length > 0) {
        editorTabsRetirement(set, get, before, immediate)()
      }
      if (waiting.length === 0) {
        return
      }
      const retire = editorTabsRetirement(set, get, before, waiting)
      const retireAfterAnswers = (): void => {
        const pending = waiting.filter((tab) => isPendingTab(tab.id)).map((tab) => tab.id)
        if (pending.length > 0) {
          afterPendingTabs(pending, retireAfterAnswers)
        } else {
          retire()
        }
      }
      retireAfterAnswers()
    },
    closeOtherTabs: (tabId) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return []
      }
      const { tab, worktreeId } = found
      const group = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
      if (!group) {
        return []
      }
      const closedIds = (state.unifiedTabsByWorktree[worktreeId] ?? [])
        .filter((item) => item.groupId === group.id && item.id !== tabId && !item.isPinned)
        .map((item) => item.id)
      get().closeUnifiedTabs(closedIds)
      return closedIds
    },

    closeTabsToRight: (tabId) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return []
      }
      const { tab, worktreeId } = found
      const group = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
      if (!group) {
        return []
      }
      const index = group.tabOrder.indexOf(tabId)
      if (index === -1) {
        return []
      }
      const closableIds = group.tabOrder
        .slice(index + 1)
        .filter(
          (id) =>
            !(state.unifiedTabsByWorktree[worktreeId] ?? []).find(
              (candidate) => candidate.id === id
            )?.isPinned
        )
      get().closeUnifiedTabs(closableIds)
      return closableIds
    },

    closeTabsToLeft: (tabId) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return []
      }
      const { tab, worktreeId } = found
      const group = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
      if (!group) {
        return []
      }
      const index = group.tabOrder.indexOf(tabId)
      if (index === -1) {
        return []
      }
      const closableIds = group.tabOrder
        .slice(0, index)
        .filter(
          (id) =>
            !(state.unifiedTabsByWorktree[worktreeId] ?? []).find(
              (candidate) => candidate.id === id
            )?.isPinned
        )
      get().closeUnifiedTabs(closableIds)
      return closableIds
    }
  }
}
