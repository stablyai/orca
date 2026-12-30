import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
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

/** As above for an agent that opens in Chat. A desktop anchors the chat to the last tab it drew, which is Setup. */
export function awaitedChatTabCommand(
  command: WindowLayoutCommand,
  saved: Pick<WorkspaceSessionState, 'tabGroups'> | null | undefined
): WindowLayoutCommand {
  if (command.type !== 'openAgentSessionTab' || command.split) {
    return command
  }
  const openTabs = (saved?.tabGroups?.[command.workspace] ?? []).flatMap((group) => group.tabOrder)
  return openTabs.length > 1 ? command : { ...command, index: 0 }
}

/** Moves a new tab ahead of the tab it precedes in the saved layout; a snapshot otherwise appends it. */
export function placeTabBeforeSavedSibling(
  groups: { tabOrder: string[] }[] | undefined,
  savedGroups: readonly { tabOrder: readonly string[] }[] | undefined,
  tabId: string
): void {
  const savedOrder = savedGroups?.find((group) => group.tabOrder.includes(tabId))?.tabOrder
  const group = groups?.find((candidate) => candidate.tabOrder.includes(tabId))
  if (!savedOrder || !group) {
    return
  }
  const savedIndex = savedOrder.indexOf(tabId)
  const next = savedOrder.slice(savedIndex + 1).find((id) => group.tabOrder.includes(id))
  if (!next) {
    return
  }
  const order = group.tabOrder.filter((id) => id !== tabId)
  order.splice(order.indexOf(next), 0, tabId)
  group.tabOrder = order
}
