// Stateless activity read for conversations' orchestration workers and live background tasks.
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import type { ConversationBots } from './external-conversation-bots'

/** What the chat's workers are doing, by the execution host's verdict; `idle` when every open one
 *  waits (on its coordinator or an answer), `none` when none is open. */
export type ConversationWorkerActivity = 'working' | 'unverifiable' | 'idle' | 'none'
export type WorkersCounts = { open: number; active: number; tasks: number }
export type WorkersSnapshot = { workersRunning?: boolean; workers?: WorkersCounts }
type WorkerFact = Pick<
  OrchestrationSessionWorker,
  'state' | 'activity' | 'pendingQuestion' | 'backgroundWait'
>
export type WorkerRead = WorkersCounts & { activity: ConversationWorkerActivity }

export type ConversationWorkersHost = {
  /** The workers each of these chats started that may still run, as its orchestration records and
   *  their hosts tell them; one read for them all. */
  read: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, readonly WorkerFact[]>>
  /** Live top-level Claude background tasks per chat; omitted where none are tracked. */
  readTasks?: (sessionIds: readonly string[]) => ReadonlyMap<string, number>
}

/** A conversation's activity and counts as one read found them; `unread` where the worker read failed. */
export type ConversationWorkerAnswer = WorkerRead | { unread: true; tasks: number } | 'unread'

export const NONE_WORKERS: WorkerRead = { activity: 'none', open: 0, active: 0, tasks: 0 }
export const CLEAR_WORKERS = { running: false, open: 0, active: 0, tasks: 0 } as const

/** Whether a conversation's workers and background tasks are hidden (Home chat, or paused/removed bot). */
export function conversationWorkersRefused(
  link: Pick<ExternalConversationLink, 'bot'>,
  bots?: Pick<ConversationBots, 'refusal'>
): boolean {
  return Boolean(link.bot?.kind === 'bot-chat' || (link.bot && bots?.refusal(link.bot.botId)))
}

/** Each conversation's activity, by session id, in one read; a paused or removed bot's workers no
 *  longer hold its conversation, whether or not the others' read succeeds. Null where none can be read. */
export async function conversationWorkerActivities(
  host: { workers?: ConversationWorkersHost; bots?: Pick<ConversationBots, 'refusal'> },
  links: readonly ExternalConversationLink[]
): Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null> {
  if (!host.workers) {
    return null
  }
  const refused = new Set(
    links.flatMap((link) => (conversationWorkersRefused(link, host.bots) ? [link.sessionId] : []))
  )
  const unique = [...new Set(links.flatMap((l) => (refused.has(l.sessionId) ? [] : [l.sessionId])))]
  let workers: Awaited<ReturnType<ConversationWorkersHost['read']>> | null = new Map()
  if (unique.length > 0) {
    try {
      workers = await host.workers.read(unique)
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      workers = null
    }
  }
  const tasks = unique.length > 0 ? host.workers.readTasks?.(unique) : undefined
  return new Map(
    links.map((link): [string, ConversationWorkerAnswer] => [
      link.sessionId,
      refused.has(link.sessionId)
        ? NONE_WORKERS
        : workers
          ? workerActivityOf(workers.get(link.sessionId) ?? [], tasks?.get(link.sessionId) ?? 0)
          : { unread: true, tasks: tasks?.get(link.sessionId) ?? 0 }
    ])
  )
}

function workerActivityOf(workers: readonly WorkerFact[], tasks = 0): WorkerRead {
  const running = workers.filter(sessionWorkerIsRunning)
  const open = running.length
  const active = running.filter(
    (worker) =>
      sessionWorkerIsWorking(worker) ||
      (worker.state === 'working' && worker.backgroundWait !== undefined)
  ).length
  const activity: ConversationWorkerActivity =
    active > 0
      ? 'working'
      : running.some((worker) => worker.state === 'unverifiable')
        ? 'unverifiable'
        : open > 0
          ? 'idle'
          : 'none'
  return { activity, open, active, tasks }
}
