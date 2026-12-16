// A frame-patched tab shows the title a workspace build would: its focused pane's live title when the frames title any pane, else its row.

import type { LiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { TerminalTabTitleUpdate } from '@/store/terminals/tabs/presentation/terminal-tab-title-batch'
import {
  shownLiveTitle,
  type FrameTitleState
} from '@/store/workspace-layout/frames/frame-slice-live-titles'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

/** A flush's tab title changes; a tab whose focused pane has no live title while the tab bar shows one lands in `dropped`. */
export type FrameTitleChanges = {
  liveTitleOf: (tabId: string) => string | undefined
  updates: TerminalTabTitleUpdate[]
  dropped: PublishedTab[]
}

export function frameTitleChanges(layer: LiveTabTitleStore): FrameTitleChanges {
  return { liveTitleOf: (tabId) => layer.terminalTitles.get(tabId), updates: [], dropped: [] }
}

/** The update `tab` needs at `focus`, or 'dropped' when only a build can show its row. */
export function frameTabTitleChange(
  titles: FrameTitleChanges,
  tab: PublishedTab,
  row: TerminalTab,
  focus: string | null | undefined,
  state: FrameTitleState
): TerminalTabTitleUpdate | 'dropped' | null {
  if (!tab.terminal?.panes.some((pane) => pane.liveTitle !== undefined)) {
    return null
  }
  const liveTitle = titles.liveTitleOf(tab.entityId)
  const title = shownLiveTitle(tab, focus, state)
  if (title === undefined) {
    return liveTitle !== undefined ? 'dropped' : null
  }
  return title !== (liveTitle ?? row.title) ? { tabId: tab.entityId, title } : null
}

/** After the build rewrote their rows: the live titles the focus left would hide them. */
export function forgetDroppedLiveTitles(layer: LiveTabTitleStore, titles: FrameTitleChanges): void {
  if (titles.dropped.length > 0) {
    layer.applyUpdates({
      terminalTitles: titles.dropped.map((tab) => [tab.entityId, undefined] as const),
      tabLabels: titles.dropped.map((tab) => [tab.id, undefined] as const)
    })
  }
}
