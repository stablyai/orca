import { sortTabOrderAlphabetically } from '../../../shared/workspace-layout/tab-groups/sort-tabs-alphabetically'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { useAppStore } from '../store'

function sortEveryGroup(): void {
  const state = useAppStore.getState()
  for (const [worktreeId, groups] of ownWorkspaceEntries(state.groupsByWorktree)) {
    const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
    for (const group of groups) {
      const next = sortTabOrderAlphabetically(group.tabOrder, tabs)
      if (next.some((id, index) => id !== group.tabOrder[index])) {
        state.reorderUnifiedTabs(group.id, next, { recordInteraction: false })
      }
    }
  }
}

/** Keeps every tab group sorted while the setting is on; any create, rename, restore or drop re-sorts. */
export function startTabsAlphabeticalSort(): () => void {
  return useAppStore.subscribe((state, previous) => {
    if (state.settings?.sortTabsAlphabetically !== true) {
      return
    }
    if (
      previous.settings?.sortTabsAlphabetically === true &&
      state.groupsByWorktree === previous.groupsByWorktree &&
      state.unifiedTabsByWorktree === previous.unifiedTabsByWorktree
    ) {
      return
    }
    sortEveryGroup()
  })
}
