import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

/**
 * The tab a call came from, whose folder a tab opened for it joins: its chat's tab, or its terminal
 * pane's tab. Main applies the folder only when the new tab opens in that tab's pane.
 */
export function callerTabId(
  runtime: { ownedChatTab(sessionId: string): { tabId: string } | null },
  caller: { sessionId?: string; paneKey?: string | null }
): string | undefined {
  return (
    (caller.sessionId ? runtime.ownedChatTab(caller.sessionId)?.tabId : undefined) ??
    (caller.paneKey ? parsePaneKey(caller.paneKey)?.tabId : undefined)
  )
}
