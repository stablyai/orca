// A stopped host's last frames still list a tab the user closed; drawn again, it would come back.
import type { AppState } from '@/store/types'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { redrawServerLayoutWorkspace } from '../../workspace-layout/server/server-layout-apply-routes'

const unanswered = new Set<string>()

const closeKey = (environmentId: string, worktreeId: string, tabId: string): string =>
  JSON.stringify([environmentId, worktreeId, toHostSessionTabId(tabId)])

export async function whileFrameDrawnCloseIsUnanswered<T>(
  environmentId: string | null,
  close: { worktreeId: string; tabId: string; reason: string },
  send: () => Promise<T>
): Promise<T> {
  if (!environmentId || close.reason !== 'user') {
    return send()
  }
  const key = closeKey(environmentId, close.worktreeId, close.tabId)
  unanswered.add(key)
  try {
    return await send()
  } finally {
    unanswered.delete(key)
  }
}

/** The server kept the tab: its frames show it again. */
export function showFrameDrawnTabAgain(
  environmentId: string,
  worktreeId: string,
  tabId: string
): void {
  unanswered.delete(closeKey(environmentId, worktreeId, tabId))
  redrawServerLayoutWorkspace(environmentId, worktreeId)
}

/** A terminal tab the user closed on a stopped host, or whose close never arrived; a running host's
 *  own frames decide. */
export function isClosedTerminalAwaitingHost(
  state: Pick<
    AppState,
    'pairedTerminalTabCloseIntentsByEnvironment' | 'tabsByWorktree' | 'wslHostStatuses'
  >,
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  if (
    !isWebTerminalSurfaceTabId(tabId) ||
    (state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
  ) {
    return false
  }
  const hostState = state.wslHostStatuses[environmentId]?.state
  if (
    (hostState === 'idle' || hostState === 'distro-stopped') &&
    unanswered.has(closeKey(environmentId, worktreeId, tabId))
  ) {
    return true
  }
  const hostTabId = toHostSessionTabId(tabId)
  return (state.pairedTerminalTabCloseIntentsByEnvironment[environmentId] ?? []).some(
    (intent) => intent.worktreeId === worktreeId && intent.hostTabIds.includes(hostTabId)
  )
}
