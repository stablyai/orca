import { clipActivityTitle } from '../../shared/bots/work/bot-activity-recorded-workers'
import { BOT_WORKER_HISTORY_LIMIT, type BotChatTreeWorker } from '../../shared/bots/chat-tree/bot-chat-tree'
import {
  botChatTreeDispatchWorker,
  type BotChatHostTree
} from '../../shared/bots/chat-tree/bot-chat-tree-model'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  workerResultSummary,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { workerLaunchSelections } from '../runtime/orchestration/workers/launch/worker-launch-observation'
import { redactFailure } from '../runtime/orchestration/workers/turn-stops/worker-turn-stop-wording'
import { readDispatchWorkers } from '../runtime/rpc/methods/orchestration/worker/session-workers-method'
import type { BotChatTreeParts } from './chat-tree/bot-chat-tree-host'

/** Read just this bot's recent settled dispatches, independently of the Chats tab's per-chat page. */
export async function readBotWorkerHistory(
  runtime: OrcaRuntimeService,
  parts: BotChatTreeParts
): Promise<BotChatHostTree> {
  const recent = parts.placed
    .filter(({ dispatch }) => dispatch.settled && !dispatch.serverEnvironmentId)
    .sort((a, b) => b.dispatch.at - a.dispatch.at || a.dispatch.id.localeCompare(b.dispatch.id))
    .slice(0, BOT_WORKER_HISTORY_LIMIT)
  const byChat = new Map<string, BotChatTreeWorker[]>()
  if (recent.length) {
    const batch = await orchestrationReader().read(
      runtime.parts.orchestration.getOrchestrationDb(),
      'dispatchWorkerRows',
      {
        dispatchIds: recent.map(({ dispatch }) => dispatch.id)
      }
    )
    const workers = await readDispatchWorkers(runtime, [...batch.workerDispatches.keys()], {
      prefetched: batch
    }).catch((): OrchestrationSessionWorker[] => [])
    const locations = new Map(workers.map((worker) => [worker.dispatchId, worker] as const))
    for (const entry of recent) {
      const { dispatch, chatId } = entry
      const row = batch.dispatches.get(dispatch.id)
      if (!row || row.status === 'pending' || row.status === 'dispatched') {
        continue
      }
      const worker = batch.workerDispatches.get(dispatch.id)
      const startedAt = Date.parse(exposeUtcTimestamp(row.dispatched_at ?? row.created_at) ?? '')
      const handle = worker?.agent_terminal_handle ?? row.assignee_handle
      const failed = dispatch.failed
      const location = locations.get(dispatch.id)
      const summary =
        failed && row.last_failure ? workerResultSummary(row.last_failure, redactFailure) : null
      const rows = byChat.get(chatId) ?? []
      rows.push({
        ...botChatTreeDispatchWorker(entry, undefined),
        ...(location
          ? {
              host: location.host,
              ...(location.hostEnvironmentId
                ? { hostId: toRuntimeExecutionHostId(location.hostEnvironmentId) }
                : {}),
              ...(location.worktreeId ? { worktreeId: location.worktreeId } : {}),
              ...(location.paneKey ? { paneKey: location.paneKey } : {})
            }
          : {}),
        title: clipActivityTitle(
          batch.taskTitles?.get(row.task_id) || dispatch.title || row.task_id
        ),
        startedAt: Number.isFinite(startedAt) ? startedAt : dispatch.at,
        ...(failed && !handle ? { neverStarted: true } : {}),
        ...(summary ? { summary } : {}),
        attempt: {
          taskId: row.task_id,
          retryOf: row.retry_of_dispatch_id ?? undefined,
          outcome: row.status === 'completed' ? 'completed' : failed ? 'failed' : 'stopped',
          ...(worker ? workerLaunchSelections(worker.start_options) : {})
        }
      })
      byChat.set(chatId, rows)
    }
  }
  return {
    ...parts.tree,
    chats: parts.tree.chats.map((chat) => {
      const finished = byChat.get(chat.chatId) ?? []
      return {
        ...chat,
        finished,
        finishedTotal: finished.length,
        failedTotal: finished.filter((worker) => worker.state === 'failed').length
      }
    })
  }
}
