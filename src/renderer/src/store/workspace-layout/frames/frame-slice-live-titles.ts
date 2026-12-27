// Frame builds title each terminal from the live title main reports for the pane it focuses.

import type { LayoutContentFacts } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

export type FocusOf = (tabId: string) => string | null | undefined

/** A terminal's title is the live title of the pane this view focuses, when main reports one. */
export function shownLiveTitle(
  tab: PublishedTab,
  focusedLeafId: string | null | undefined
): string | undefined {
  const panes = tab.terminal?.panes ?? []
  return (panes.find((pane) => pane.leafId === focusedLeafId) ?? panes[0])?.liveTitle
}

/** Terminal entity id → the live title main reports for the pane `focusOf` names. */
export function liveTitlesByTabId(
  layouts: WorkspaceLayoutCache,
  focusOf: FocusOf
): Map<string, string> {
  const titles = new Map<string, string>()
  for (const tab of Object.values(layouts).flatMap((layout) => layout.tabs)) {
    const liveTitle = shownLiveTitle(tab, focusOf(tab.entityId))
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
  after: FocusOf
): boolean {
  return Object.values(layouts).some((layout) =>
    layout.tabs.some(
      (tab) =>
        tab.terminal &&
        shownLiveTitle(tab, after(tab.entityId)) !== shownLiveTitle(tab, before(tab.entityId))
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
