import {
  afterPendingTabs,
  isPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { editorTabsRetirement } from '../editor/tabs/editor-tab-retirement'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'
import { editorPlacementIndex } from '../editor/tabs/workspace-editor-files'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { findGroupForTab, findTabAndWorktree } from './tab-group-state'

// A pending open may hand off to a pending close before the owner answers.
function waitForCloseAnswers(ids: readonly string[], resume: () => void): boolean {
  const pending = ids.filter(isPendingTab)
  if (pending.length === 0) {
    return false
  }
  afterPendingTabs(pending, () => {
    // Main signals the pending tab before its close handler records browser history and selection.
    queueMicrotask(() => {
      if (!waitForCloseAnswers(ids, resume)) {
        resume()
      }
    })
  })
  return true
}

export function createTabsBulkCloseActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'closeUnifiedTabs' | 'closeOtherTabs' | 'closeTabsToRight' | 'closeTabsToLeft'> {
  return {
    closeUnifiedTabs: (tabIds, options) => {
      const before = get()
      const ids = [...new Set(tabIds)].filter((id) => !isTabClosePending(id))
      const byId = editorPlacementIndex(before.unifiedTabsByWorktree).tabById
      const editors = new Map<string, Tab>()
      for (const id of ids) {
        const tab = byId.get(id)
        if (tab && isEditorTabContentType(tab.contentType)) {
          editors.set(id, tab)
        }
      }
      const retire = editorTabsRetirement(set, get, before, [...editors.values()])
      let offset = 0
      const advance = (): void => {
        while (offset < ids.length) {
          const start = offset
          const adjacent: Tab[] = []
          while (offset < ids.length && editors.has(ids[offset])) {
            adjacent.push(editors.get(ids[offset++])!)
          }
          const closing = (options?.selectEditors?.(adjacent) ?? adjacent).filter(
            (tab) =>
              !isTabClosePending(tab.id) &&
              get().closeUnifiedTab(tab.id, { editorRetirementHandled: true })
          )
          if (start === offset) {
            const id = ids[offset++]
            if (options) {
              options.closeNonEditor(id)
            } else {
              const tab = byId.get(id)
              if (
                tab?.contentType === 'browser' &&
                get().browserTabsByWorktree[tab.worktreeId]?.some(
                  (item) => item.id === tab.entityId
                )
              ) {
                get().closeBrowserTab(tab.entityId)
              } else {
                get().closeUnifiedTab(id)
              }
            }
          }
          if (
            waitForCloseAnswers(ids.slice(start, offset), () => {
              retire(closing)
              advance()
            })
          ) {
            return
          }
          retire(closing)
        }
        options?.settled()
      }
      advance()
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
