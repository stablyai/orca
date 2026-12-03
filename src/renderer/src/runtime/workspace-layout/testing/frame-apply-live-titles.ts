// The frame-apply oracles compare titles as the tab bar shows them: a live title layer entry over the store row.

import type { AppState } from '@/store/types'
import type { LiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'

type Titled = { id: string }

/** Each row's shown text: its live entry, which a store write that changed the row's text drops. */
function shownRows<T extends Titled>(
  rows: readonly T[] | undefined,
  rowsBefore: readonly T[] | undefined,
  text: (row: T) => string,
  withText: (row: T, value: string) => T,
  live: (id: string) => string | undefined
): T[] | undefined {
  if (!rows) {
    return undefined
  }
  const before = new Map((rowsBefore ?? []).map((row) => [row.id, text(row)]))
  return rows.map((row) => {
    const value = live(row.id)
    return value !== undefined && before.get(row.id) === text(row) ? withText(row, value) : row
  })
}

/** `state` with the live titles and labels of `keys` shown, against the store's `before`. */
export function withLiveTitlesShown(
  state: AppState,
  before: AppState,
  keys: readonly string[],
  live: LiveTabTitleStore | undefined
): AppState {
  if (!live || (live.terminalTitles.size === 0 && live.tabLabels.size === 0)) {
    return state
  }
  const tabsByWorktree = { ...state.tabsByWorktree }
  const unifiedTabsByWorktree = { ...state.unifiedTabsByWorktree }
  for (const key of keys) {
    const tabs = shownRows(
      state.tabsByWorktree[key],
      before.tabsByWorktree[key],
      (tab) => tab.title,
      (tab, title) => ({ ...tab, title }),
      (id) => live.terminalTitles.get(id)
    )
    if (tabs) {
      tabsByWorktree[key] = tabs
    }
    const entries = shownRows(
      state.unifiedTabsByWorktree[key],
      before.unifiedTabsByWorktree[key],
      (entry) => entry.label,
      (entry, label) => ({ ...entry, label }),
      (id) => live.tabLabels.get(id)
    )
    if (entries) {
      unifiedTabsByWorktree[key] = entries
    }
  }
  return { ...state, tabsByWorktree, unifiedTabsByWorktree }
}
