// Types and reading projection for a chat conversation's orchestration workers.
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import type { ConversationBots } from './external-conversation-bots'

export type ConversationWorkerActivity = 'working' | 'unverifiable' | 'idle' | 'none'

export type ConversationWorkerFact = Pick<
  OrchestrationSessionWorker,
  'state' | 'activity' | 'pendingQuestion'
> & {
  host?: 'local' | 'remote'
  remoteHostId?: string | null
  needsRemotePoll?: boolean
  paneKey?: string | null
  ptyId?: string | null
  chatSessionId?: string | null
}

export type ConversationWorkersEventHandlers = {
  onSessionWorkersChanged: (sessionId: string) => void
  onPaneChanged: (paneKey: string) => void
  onChatSessionChanged: (chatSessionId: string) => void
  onRemoteHostReconnected: (hostId: string) => void
  isWatchingPane: (paneKey: string) => boolean
  isWatchingChatSession: (chatSessionId: string) => boolean
}

export type ConversationWorkersHost = {
  read: (
    sessionIds: readonly string[]
  ) => Promise<ReadonlyMap<string, readonly ConversationWorkerFact[]>>
  subscribe?: (handlers: ConversationWorkersEventHandlers) => () => void
  subscribePtyExit?: (ptyId: string, onExit: () => void) => () => void
}

export type ConversationWorkerWatch = {
  needsRemotePoll: boolean
  paneKeys: ReadonlySet<string>
  ptyIds: ReadonlySet<string>
  chatSessionIds: ReadonlySet<string>
  remoteHostIds: ReadonlySet<string>
}

export type ConversationWorkerReading = {
  activity: ConversationWorkerActivity
  watch?: ConversationWorkerWatch
}

export type ConversationWorkerAnswer =
  | ConversationWorkerActivity
  | ConversationWorkerReading
  | 'unread'

const EMPTY_SET: ReadonlySet<string> = new Set()
export const EMPTY_WORKER_WATCH: ConversationWorkerWatch = {
  needsRemotePoll: false,
  paneKeys: EMPTY_SET,
  ptyIds: EMPTY_SET,
  chatSessionIds: EMPTY_SET,
  remoteHostIds: EMPTY_SET
}

export async function conversationWorkerActivities(
  host: { workers?: ConversationWorkersHost; bots?: ConversationBots },
  links: readonly ExternalConversationLink[]
): Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null> {
  if (!host.workers) {
    return null
  }
  const refused = new Set(
    links.flatMap((link) =>
      link.bot && host.bots?.refusal(link.bot.botId) ? [link.sessionId] : []
    )
  )
  const read = links.flatMap((link) => (refused.has(link.sessionId) ? [] : [link.sessionId]))
  let workers: Awaited<ReturnType<ConversationWorkersHost['read']>> | null = new Map()
  if (read.length > 0) {
    try {
      workers = await host.workers.read([...new Set(read)])
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      workers = null
    }
  }
  return new Map(
    links.map((link): [string, ConversationWorkerAnswer] => [
      link.sessionId,
      refused.has(link.sessionId)
        ? 'none'
        : workers
          ? workerReadingOf(workers.get(link.sessionId) ?? [])
          : 'unread'
    ])
  )
}

export function conversationWorkerHostDeps(host: {
  workers?: ConversationWorkersHost
  bots?: ConversationBots
}) {
  return {
    workerActivities: (links: readonly ExternalConversationLink[]) =>
      conversationWorkerActivities(host, links),
    workerSubscriptions: {
      subscribeWorkers: (handlers: ConversationWorkersEventHandlers) =>
        host.workers?.subscribe?.(handlers) ?? (() => {}),
      subscribePtyExit: (ptyId: string, onExit: () => void) =>
        host.workers?.subscribePtyExit?.(ptyId, onExit) ?? (() => {})
    }
  }
}

export function resolveConversationWorkerReading(
  answer: ConversationWorkerAnswer,
  prior: { running: boolean; open: boolean; watch: ConversationWorkerWatch } | undefined
): { activity: ConversationWorkerActivity; watch: ConversationWorkerWatch } {
  if (answer === 'unread') {
    return {
      activity: prior?.running ? 'unverifiable' : prior?.open ? 'idle' : 'none',
      watch: prior?.watch ?? EMPTY_WORKER_WATCH
    }
  }
  return typeof answer === 'string'
    ? { activity: answer, watch: EMPTY_WORKER_WATCH }
    : { activity: answer.activity, watch: answer.watch ?? EMPTY_WORKER_WATCH }
}

function workerReadingOf(workers: readonly ConversationWorkerFact[]): ConversationWorkerReading {
  const running = workers.filter(sessionWorkerIsRunning)
  const activity: ConversationWorkerActivity = running.some(sessionWorkerIsWorking)
    ? 'working'
    : running.some((worker) => worker.state === 'unverifiable')
      ? 'unverifiable'
      : running.length > 0
        ? 'idle'
        : 'none'
  if (running.length === 0) {
    return { activity, watch: EMPTY_WORKER_WATCH }
  }
  let needsRemotePoll = false
  const paneKeys = new Set<string>()
  const ptyIds = new Set<string>()
  const chatSessionIds = new Set<string>()
  const remoteHostIds = new Set<string>()
  for (const worker of running) {
    if (worker.needsRemotePoll ?? worker.host === 'remote') {
      needsRemotePoll = true
    }
    if (worker.paneKey) {
      paneKeys.add(worker.paneKey)
    }
    if (worker.ptyId) {
      ptyIds.add(worker.ptyId)
    }
    if (worker.chatSessionId) {
      chatSessionIds.add(worker.chatSessionId)
    }
    if (worker.remoteHostId) {
      remoteHostIds.add(worker.remoteHostId)
    }
  }
  return {
    activity,
    watch: { needsRemotePoll, paneKeys, ptyIds, chatSessionIds, remoteHostIds }
  }
}
