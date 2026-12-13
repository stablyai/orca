import {
  sortTabOrderAlphabetically,
  type SortableTab
} from '../../../shared/workspace-layout/tab-groups/sort-tabs-alphabetically'
import { resolveTerminalTabTitle } from '../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  liveTabTitleStoreFor,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { useAppStore } from '../store'

function sortEveryGroup(): void {
  const state = useAppStore.getState()
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  for (const [worktreeId, groups] of ownWorkspaceEntries(state.groupsByWorktree)) {
    const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
    const terminals = new Map((state.tabsByWorktree[worktreeId] ?? []).map((t) => [t.id, t]))
    // Why: sort by the title the strip draws (quick-command label, live title, generated title), not the stored label.
    const resolveTitle = (tab: SortableTab): string => {
      const terminal =
        tab.contentType === 'terminal' && tab.entityId ? terminals.get(tab.entityId) : undefined
      if (!terminal) {
        return tab.customLabel?.trim() || tab.label
      }
      return resolveTerminalTabTitle(
        {
          ...terminal,
          title: readLiveTerminalTabTitle(terminal.id, terminal.title, useAppStore),
          customTitle: tab.customLabel
        },
        generatedTitlesEnabled,
        tab.label
      )
    }
    for (const group of groups) {
      const next = sortTabOrderAlphabetically(group.tabOrder, tabs, resolveTitle)
      if (next.some((id, index) => id !== group.tabOrder[index])) {
        state.reorderUnifiedTabs(group.id, next, { recordInteraction: false })
      }
    }
  }
}

/** Keeps every tab group sorted while the setting is on; any create, rename, restore, title change or drop re-sorts. */
export function startTabsAlphabeticalSort(): () => void {
  let running = false
  let rerun = false
  // Why: a reorder notifies this subscription synchronously; a nested pass would resume against stale
  // snapshots, so notifications during a pass only request another pass over the latest state.
  const run = (): void => {
    if (running) {
      rerun = true
      return
    }
    running = true
    try {
      do {
        rerun = false
        if (useAppStore.getState().settings?.sortTabsAlphabetically === true) {
          sortEveryGroup()
        }
      } while (rerun)
    } finally {
      running = false
    }
  }
  const unsubscribeStore = useAppStore.subscribe((state, previous) => {
    if (state.settings?.sortTabsAlphabetically !== true) {
      return
    }
    if (
      previous.settings?.sortTabsAlphabetically === true &&
      state.groupsByWorktree === previous.groupsByWorktree &&
      state.unifiedTabsByWorktree === previous.unifiedTabsByWorktree &&
      state.tabsByWorktree === previous.tabsByWorktree &&
      state.settings?.tabAutoGenerateTitle === previous.settings?.tabAutoGenerateTitle
    ) {
      return
    }
    run()
  })
  // Live-only title updates change what the strip shows without touching the maps above.
  const unsubscribeLive = liveTabTitleStoreFor(useAppStore).subscribeAny(() => {
    if (useAppStore.getState().settings?.sortTabsAlphabetically === true) {
      run()
    }
  })
  return () => {
    unsubscribeStore()
    unsubscribeLive()
  }
}
