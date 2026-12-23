import { useEffect } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { appendHistoryEntry } from '@/store/slices/ui/workspace-navigation-history'

const SEAM_TAB_HISTORY_FIELDS = [
  'activeWorktreeId',
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree'
] as const

type TabHistoryStore = Pick<typeof useAppStore, 'getState' | 'setState' | 'subscribe'>

function activeTabId(state: AppState): string | null {
  const worktreeId = state.activeWorktreeId
  return worktreeId ? (selectActiveTabForWorktree(state, worktreeId)?.id ?? null) : null
}

/** A tab switch inside one workspace: keeps the tab being left as its own Back step. */
export function recordWorkspaceTabSwitch(
  store: Pick<TabHistoryStore, 'setState'>,
  worktreeId: string,
  fromTabId: string,
  toTabId: string
): void {
  const from = { kind: 'workspace-tab' as const, worktreeId, tabId: fromTabId }
  const to = { kind: 'workspace-tab' as const, worktreeId, tabId: toTabId }
  store.setState((s) => {
    if (s.worktreeNavHistory[s.worktreeNavHistoryIndex] !== worktreeId) {
      // Why: after an unrecorded tab close the cursor may sit on another tab; keep the one left as a step.
      return appendHistoryEntry(appendHistoryEntry(s, from), to)
    }
    // Why: the plain workspace entry would reopen on whichever tab is active then, not the one left.
    const history = s.worktreeNavHistory.slice()
    history[s.worktreeNavHistoryIndex] = from
    return appendHistoryEntry(
      { worktreeNavHistory: history, worktreeNavHistoryIndex: s.worktreeNavHistoryIndex },
      to
    )
  })
}

export function subscribeWorkspaceTabHistory(store: TabHistoryStore): () => void {
  let last = { worktreeId: store.getState().activeWorktreeId, tabId: activeTabId(store.getState()) }
  return store.subscribe((state, prev) => {
    if (
      state.activeWorktreeId === prev.activeWorktreeId &&
      state.activeGroupIdByWorktree === prev.activeGroupIdByWorktree &&
      state.groupsByWorktree === prev.groupsByWorktree &&
      state.unifiedTabsByWorktree === prev.unifiedTabsByWorktree
    ) {
      return
    }
    const next = { worktreeId: state.activeWorktreeId, tabId: activeTabId(state) }
    if (next.worktreeId === last.worktreeId && next.tabId === last.tabId) {
      return
    }
    const previous = last
    last = next
    const worktreeId = next.worktreeId
    if (
      state.isNavigatingHistory ||
      state.activeView !== 'terminal' ||
      worktreeId === null ||
      worktreeId !== previous.worktreeId ||
      previous.tabId === null ||
      next.tabId === null ||
      // Why: a close moves to another tab on its own; that is not a place the user went.
      !(state.unifiedTabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === previous.tabId)
    ) {
      return
    }
    recordWorkspaceTabSwitch(store, worktreeId, previous.tabId, next.tabId)
  })
}

/** Records switching tabs inside any workspace in Back/Forward history, so a swipe steps between them. */
export function WorkspaceTabHistoryGate(): null {
  useEffect(
    () =>
      subscribeWorkspaceTabHistory({
        getState: useAppStore.getState,
        setState: useAppStore.setState,
        subscribe: (listener) => useAppStore.subscribeKeys(SEAM_TAB_HISTORY_FIELDS, listener)
      }),
    []
  )
  return null
}
