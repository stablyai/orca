// A server's frames list a tab until the server takes its close; drawn again, it would come back.
import type { AppState } from '@/store/types'
import { toHostSessionTabId } from '#shared/workspace-layout/terminal-surface-id'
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

/** Closed by the user, and the server has not taken it yet or never received it. */
export function isUserCloseUndecided(
  state: Pick<AppState, 'pairedTerminalTabCloseIntentsByEnvironment'>,
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  const hostTabId = toHostSessionTabId(tabId)
  return (
    unanswered.has(closeKey(environmentId, worktreeId, tabId)) ||
    (state.pairedTerminalTabCloseIntentsByEnvironment[environmentId] ?? []).some(
      (intent) => intent.worktreeId === worktreeId && intent.hostTabIds.includes(hostTabId)
    )
  )
}
