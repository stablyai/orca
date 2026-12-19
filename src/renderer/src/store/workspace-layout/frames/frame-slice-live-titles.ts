// Frame builds title each terminal from the live title main reports for the pane it focuses.

import type { LayoutContentFacts } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { titleAfterConfirmedShell } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-title-reset'
import { paneKeyOf } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { AppState } from '../../types'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

export type FocusOf = (tabId: string) => string | null | undefined
export type FrameTitleState = Pick<
  AppState,
  | 'terminalLayoutsByTabId'
  | 'paneForegroundAgentByPaneKey'
  | 'runtimePaneTitleAuthoritativeRevisionByTabId'
>

/** A terminal's title is the live title of the pane this view focuses, when main reports one. */
export function shownLiveTitle(
  tab: PublishedTab,
  focusedLeafId: string | null | undefined,
  state?: FrameTitleState
): string | undefined {
  const panes = tab.terminal?.panes ?? []
  const pane = panes.find((candidate) => candidate.leafId === focusedLeafId) ?? panes[0]
  if (
    pane?.liveTitle &&
    pane.ptyId &&
    state?.runtimePaneTitleAuthoritativeRevisionByTabId?.[tab.entityId] &&
    state.terminalLayoutsByTabId[tab.entityId]?.ptyIdsByLeafId?.[pane.leafId] === pane.ptyId &&
    state.paneForegroundAgentByPaneKey[paneKeyOf(tab.entityId, pane.leafId)]?.shellForeground
  ) {
    return titleAfterConfirmedShell(pane.liveTitle, tab.terminal?.defaultTitle) ?? pane.liveTitle
  }
  return pane?.liveTitle
}

/** Terminal entity id → the live title main reports for the pane `focusOf` names. */
export function liveTitlesByTabId(
  layouts: WorkspaceLayoutCache,
  focusOf: FocusOf,
  state?: FrameTitleState
): Map<string, string> {
  const titles = new Map<string, string>()
  for (const tab of Object.values(layouts).flatMap((layout) => layout.tabs)) {
    const liveTitle = shownLiveTitle(tab, focusOf(tab.entityId), state)
    if (liveTitle !== undefined) {
      titles.set(tab.entityId, liveTitle)
    }
  }
  return titles
}

/** Whether any terminal shows another live title at `after`'s focus than at `before`'s. */
export function focusRetitles(
  layouts: WorkspaceLayoutCache,
  before: FocusOf,
  after: FocusOf,
  state?: FrameTitleState
): boolean {
  return Object.values(layouts).some((layout) =>
    layout.tabs.some(
      (tab) =>
        tab.terminal &&
        shownLiveTitle(tab, after(tab.entityId), state) !==
          shownLiveTitle(tab, before(tab.entityId), state)
    )
  )
}

export function withLiveTitles(
  facts: LayoutContentFacts,
  liveTitles: ReadonlyMap<string, string>
): LayoutContentFacts {
  const terminalRows = { ...facts.terminalRows }
  for (const [tabId, title] of liveTitles) {
    terminalRows[tabId] = { ...terminalRows[tabId], title }
  }
  return { ...facts, terminalRows }
}
