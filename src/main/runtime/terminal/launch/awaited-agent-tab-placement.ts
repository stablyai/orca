import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { TerminalCreateOptions } from './terminal-create-options'

/** Setup opened ahead of the agent, so the agent's tab goes first; later agent tabs append. */
export function awaitedAgentTabPlacement(
  awaiting: Set<string>,
  workspaceKey: string,
  saved: Pick<WorkspaceSessionState, 'tabGroups'> | null | undefined,
  opts: Pick<TerminalCreateOptions, 'launchAgent' | 'afterTabId'>
): { index?: number } {
  if (!opts.launchAgent || !awaiting.delete(workspaceKey) || opts.afterTabId) {
    return {}
  }
  const openTabs = (saved?.tabGroups?.[workspaceKey] ?? []).flatMap((group) => group.tabOrder)
  // More than Setup means the user has since arranged tabs of their own.
  return openTabs.length > 1 ? {} : { index: 0 }
}

/** Moves a new tab ahead of the tab it precedes in the saved layout; a snapshot otherwise appends it. */
export function placeTabBeforeSavedSibling(
  groups: { tabOrder: string[] }[] | undefined,
  savedGroups: readonly { tabOrder: readonly string[] }[] | undefined,
  tabId: string
): void {
  const savedOrder = savedGroups?.find((group) => group.tabOrder.includes(tabId))?.tabOrder
  const group = groups?.find((candidate) => candidate.tabOrder.includes(tabId))
  const next = savedOrder?.[savedOrder.indexOf(tabId) + 1]
  if (!group || !next || !group.tabOrder.includes(next)) {
    return
  }
  const order = group.tabOrder.filter((id) => id !== tabId)
  order.splice(order.indexOf(next), 0, tabId)
  group.tabOrder = order
}
