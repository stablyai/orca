import type { OpenTabFolder } from '../../../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { callerTabId } from '../../../../../../session-tabs/layout/caller-tab-folder'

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
  const tabId = callerTabId(runtime, {
    sessionId: caller?.kind !== 'peer' ? caller?.sessionId : undefined,
    paneKey: coordinatorPaneKey
  })
  return tabId ? { withTabId: tabId } : undefined
}
