import { openOrchestrationWorker, revealWorkerPane } from '@/lib/open-orchestration-worker'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { botOpensAgentAt } from '@/lib/workspace/ownership/bot-member-limit'
import type { Bot } from '#shared/bot-types'
import type { BotWorkerRow } from '#shared/bots/work/bot-activity-model'

/** What a click on a bot's worker row opens, wherever the row is listed; null when nothing can.
 *  The bot's own host is where its workers' Dispatches live. */
export function botWorkerRowOpener(
  row: BotWorkerRow,
  bot: BotOnHost & Pick<Bot, 'shareViewer' | 'folderWorkspaceId'>,
  signal?: AbortSignal
): (() => boolean | Promise<boolean>) | null {
  const { worker, workspaceId } = row
  if (
    !botOpensAgentAt(
      bot,
      worker && { worktreeId: worker.worktreeId, sessionId: worker.chatSessionId }
    )
  ) {
    return null
  }
  // A handed agent has no Dispatch to reopen; reveal its pane where it runs.
  if (!worker && !row.dispatchId) {
    return workspaceId ? () => revealWorkerPane(workspaceId, row.paneKey, row.hostId) : null
  }
  return () =>
    openOrchestrationWorker(
      worker ?? { ...row, worktreeId: workspaceId, chatSessionId: null },
      botTarget(bot),
      signal
    )
}
