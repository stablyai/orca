// The frame-apply oracles compare titles as the tab bar shows them: a live title layer entry over the store row.

import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import {
  shownLiveTitleStore,
  type LiveTabTitleStore
} from '@/store/keyed-subscriptions/live-tab-title-store'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'

/** A live title layer's entries: terminal titles by terminal id, tab-bar labels by tab id. */
export type LiveTitles = {
  terminal: (tabId: string) => string | undefined
  label: (tabId: string) => string | undefined
}

/** The live layer as it stands before a flush, and the layer itself, read after it. */
export type FrameApplyLiveTitles = { before: LiveTitles; after: LiveTitles }

const NO_LIVE_TITLES: LiveTitles = { terminal: () => undefined, label: () => undefined }

export function readLiveTitles(store: LiveTabTitleStore): LiveTitles {
  return {
    terminal: (id) => store.terminalTitles.get(id),
    label: (id) => store.tabLabels.get(id)
  }
}

/** Taken before a flush writes any title: the layer as it stood, and the layer read later. */
export function liveTitlesAcrossFlush(store: { getState: () => unknown }): FrameApplyLiveTitles {
  const layer = shownLiveTitleStore(store)
  return { before: snapshotLiveTitles(layer), after: readLiveTitles(layer) }
}

/** A copy, so the flush's own title writes stay out of it. */
export function snapshotLiveTitles(store: LiveTabTitleStore): LiveTitles {
  if (store.terminalTitles.size === 0 && store.tabLabels.size === 0) {
    return NO_LIVE_TITLES
  }
  const terminal = new Map(store.terminalTitles.entries())
  const label = new Map(store.tabLabels.entries())
  return { terminal: (id) => terminal.get(id), label: (id) => label.get(id) }
}

type Shown = (
  row: { id: string; entityId: string; text: string },
  key: string,
  live: (id: string) => string | undefined
) => string | undefined

/** `state` with the tab rows and tab-bar entries of `keys` showing what `shown` picks. */
function withShownTitles(
  state: AppState,
  keys: readonly string[],
  live: LiveTitles,
  shown: Shown
): AppState {
  const tabsByWorktree = { ...state.tabsByWorktree }
  const unifiedTabsByWorktree = { ...state.unifiedTabsByWorktree }
  for (const key of keys) {
    const tabs = state.tabsByWorktree[key]
    if (tabs) {
      tabsByWorktree[key] = tabs.map((tab) => {
        const title = shown({ id: tab.id, entityId: tab.id, text: tab.title }, key, live.terminal)
        return title === undefined ? tab : { ...tab, title }
      })
    }
    const entries = state.unifiedTabsByWorktree[key]
    if (entries) {
      unifiedTabsByWorktree[key] = entries.map((entry) => {
        const label = shown(
          { id: entry.id, entityId: entry.entityId, text: entry.label },
          key,
          live.label
        )
        return label === undefined ? entry : { ...entry, label }
      })
    }
  }
  return { ...state, tabsByWorktree, unifiedTabsByWorktree }
}

/** A live entry outlives only a store write that left the row's text as `before` had it. */
function keptOver(before: AppState): Shown {
  const textBefore = new Map<string, string>()
  for (const tabs of ownWorkspaceValues(before.tabsByWorktree)) {
    for (const tab of tabs) {
      textBefore.set(tab.id, tab.title)
    }
  }
  for (const entries of ownWorkspaceValues(before.unifiedTabsByWorktree)) {
    for (const entry of entries) {
      textBefore.set(entry.id, entry.label)
    }
  }
  return (row, _key, live) => {
    const value = live(row.id)
    return value !== undefined && textBefore.get(row.id) === row.text ? value : undefined
  }
}

/** The flushed store as the tab bar shows it. A pure flush result never ran the title writes, so
 *  it shows the layer as it was; the store after the flush shows the layer as it is. */
export function shownFlushResult(
  state: AppState,
  before: AppState,
  keys: readonly string[],
  live: FrameApplyLiveTitles | undefined,
  pure: boolean
): AppState {
  if (!live) {
    return state
  }
  return pure
    ? withShownTitles(state, keys, live.before, keptOver(before))
    : withShownTitles(state, keys, live.after, (row, _key, read) => read(row.id))
}

/** The full build as the tab bar would show it: the layer as it stood before the flush, on a row
 *  the build left as it was, unless the frames now publish that tab's own live title. */
export function shownFullBuild(
  built: AppState,
  before: AppState,
  keys: readonly string[],
  cache: WorkspaceLayoutCache,
  live: FrameApplyLiveTitles | undefined
): AppState {
  if (!live) {
    return built
  }
  const framesTitle = (key: string, entityId: string): boolean =>
    cache[key]?.tabs.some(
      (tab) =>
        tab.entityId === entityId &&
        tab.terminal?.panes.some((pane) => pane.liveTitle !== undefined)
    ) === true
  const kept = keptOver(before)
  return withShownTitles(built, keys, live.before, (row, key, read) =>
    framesTitle(key, row.entityId) ? undefined : kept(row, key, read)
  )
}
