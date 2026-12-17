import type { OpenTabFolder } from '../../../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { parsePaneKey } from '../../../../../../../../shared/workspace-layout/stable-pane-id'

/**
 * The folder a worker's new tab joins: `--group` by name, else its coordinator's folder, which main
 * applies only when the worker's tab opens in the coordinator's pane and that tab is in a folder.
 */
export function workerTabFolder(
  runtime: { ownedChatTab(sessionId: string): { tabId: string } | null },
  group: string | undefined,
  coordinatorPaneKey: string | null | undefined,
  /** The session caller the dispatch entry resolved; a paired Orca's has no tab here. */
  caller: { kind?: 'peer'; sessionId?: string } | undefined
): OpenTabFolder | undefined {
  if (group !== undefined) {
    return { name: group }
  }
  // A chat coordinator's tab is its session's; a terminal's is the tab of its pane.
  const chatTabId =
    caller?.kind !== 'peer' && caller?.sessionId
      ? runtime.ownedChatTab(caller.sessionId)?.tabId
      : undefined
  const tabId =
    chatTabId ?? (coordinatorPaneKey ? parsePaneKey(coordinatorPaneKey)?.tabId : undefined)
  return tabId ? { withTabId: tabId } : undefined
}
