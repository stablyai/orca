import type { LayoutApplyReply } from '../../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../../../../terminal/layout/runtime-layout-apply'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { recordWorkerResumeTitle } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'

/** Keep a held worker's saved name current; never fails the rename itself. */
export function captureWorkerTabRename(
  db: OrchestrationDb | null,
  tabId: string,
  title: string | null
): void {
  try {
    if (db) {
      recordWorkerResumeTitle(db, tabId, title?.trim() || null)
    }
  } catch (error) {
    console.warn('[orchestration] saving a renamed worker tab failed', error)
  }
}

/** Every manual rename main's layout commits: the window's, the CLI's and a phone's. Batched
 *  `renameTabs` carry only generated names. */
export function savingWorkerTabRenames(
  runtime: { getExistingOrchestrationDb: () => OrchestrationDb | null },
  command: WindowLayoutCommand
): (reply: LayoutApplyReply) => LayoutApplyReply {
  return (reply) => {
    if (reply.ok && command.type === 'renameTab' && command.kind === 'custom') {
      captureWorkerTabRename(runtime.getExistingOrchestrationDb(), command.tabId, command.title)
    }
    return reply
  }
}
