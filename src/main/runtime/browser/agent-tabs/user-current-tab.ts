import type { PersonPick } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'

type PickReader = (worktreeId: string) => PersonPick | undefined

/** Marks each workspace's tab the user last selected, on the engine or a paired desktop. */
export function markUserCurrentTabs(
  tabs: BrowserTabInfo[],
  picks: readonly (PickReader | undefined)[],
  shownPageIds: ReadonlySet<string>
): BrowserTabInfo[] {
  return tabs.map((tab) => {
    const pick = latestPick(picks, tab.worktreeId)
    // Before any selection this run, the tab open in the tab bar is the user's.
    const current = pick ? pick.pageId === tab.browserPageId : shownPageIds.has(tab.browserPageId)
    return current ? { ...tab, userCurrent: true } : tab
  })
}

function latestPick(
  picks: readonly (PickReader | undefined)[],
  worktreeId: string | null | undefined
): PersonPick | undefined {
  if (!worktreeId) {
    return undefined
  }
  return picks
    .flatMap((read) => read?.(worktreeId) ?? [])
    .toSorted((left, right) => right.at - left.at)[0]
}
