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
  const shownWorktrees = new Set(
    tabs.filter((tab) => shownPageIds.has(tab.browserPageId)).map((tab) => tab.worktreeId)
  )
  return tabs.map((tab) => {
    const pick = latestPick(picks, open, tab.worktreeId, shownWorktrees.has(tab.worktreeId))
    const current = pick ? pick.pageId === tab.browserPageId : shownPageIds.has(tab.browserPageId)
    return current ? { ...tab, userCurrent: true } : tab
  })
}

function latestPick(
  picks: readonly (PickReader | undefined)[],
  open: ReadonlySet<string>,
  worktreeId: string | null | undefined,
  hasShownTab: boolean
): PersonPick | undefined {
  if (!worktreeId) {
    return undefined
  }
  const selections = picks.flatMap((read) => read?.(worktreeId) ?? [])
  const latestOpen = selections
    .filter((pick) => open.has(pick.pageId))
    .toSorted((left, right) => right.at - left.at)[0]
  // Without a visible browser tab, losing the last open pick can send an agent to another agent's tab.
  return latestOpen && hasShownTab && selections.some((pick) => pick.at > latestOpen.at)
    ? undefined
    : latestOpen
}
