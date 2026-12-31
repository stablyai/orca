import type { PersonPick } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'

type PickReader = (worktreeId: string) => PersonPick | undefined

/** Marks each workspace's tab the user last selected, on the engine or a paired desktop. */
export function markUserCurrentTabs(
  tabs: BrowserTabInfo[],
  picks: readonly (PickReader | undefined)[],
  shownPageIds: ReadonlySet<string>
): BrowserTabInfo[] {
  const open = new Set(tabs.map((tab) => tab.browserPageId))
  return tabs.map((tab) => {
    const pick = latestPick(picks, open, tab.worktreeId)
    // With nothing selected this run, or that tab closed, the tab open in the tab bar is the user's.
    const current = pick ? pick.pageId === tab.browserPageId : shownPageIds.has(tab.browserPageId)
    return current ? { ...tab, userCurrent: true } : tab
  })
}

function latestPick(
  picks: readonly (PickReader | undefined)[],
  open: ReadonlySet<string>,
  worktreeId: string | null | undefined
): PersonPick | undefined {
  if (!worktreeId) {
    return undefined
  }
  return picks
    .flatMap((read) => read?.(worktreeId) ?? [])
    .filter((pick) => open.has(pick.pageId))
    .toSorted((left, right) => right.at - left.at)[0]
}
