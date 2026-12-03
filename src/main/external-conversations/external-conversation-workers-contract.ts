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
  statusExpiresAt?: number | null
}

export type ConversationWorkersEventHandlers = {
  onSessionWorkersChanged: (sessionId: string) => void
  onPaneChanged: (paneKey: string) => void
  onChatSessionChanged: (chatSessionId: string) => void
  onRemoteHostReconnected: (hostId: string) => void
  noteDirtyPane?: (paneKey: string) => void
  noteDirtyChatSession?: (chatSessionId: string) => void
  isReading?: () => boolean
  isWatchingPane: (paneKey: string) => boolean
  isWatchingChatSession: (chatSessionId: string) => boolean
}

export type ConversationWorkersHost = {
  read: (ids: readonly string[]) => Promise<ReadonlyMap<string, readonly ConversationWorkerFact[]>>
  subscribe?: (handlers: ConversationWorkersEventHandlers) => () => void
  subscribePtyExit?: (ptyId: string, onExit: () => void) => () => void
}

export type ConversationWorkerWatch = {
  needsRemotePoll: boolean
  paneKeys: ReadonlySet<string>
  ptyIds: ReadonlySet<string>
  chatSessionIds: ReadonlySet<string>
  remoteHostIds: ReadonlySet<string>
  statusExpiresAt?: number | null
}

export type ConversationWorkerAnswer =
  | ConversationWorkerActivity
  | { activity: ConversationWorkerActivity; watch?: ConversationWorkerWatch }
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
    links.flatMap((l) => (l.bot && host.bots?.refusal(l.bot.botId) ? [l.sessionId] : []))
  )
  const read = [...new Set(links.flatMap((l) => (refused.has(l.sessionId) ? [] : [l.sessionId])))]
  let workers: Awaited<ReturnType<ConversationWorkersHost['read']>> | null = new Map()
  if (read.length > 0) {
    try {
      workers = await host.workers.read(read)
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      workers = null
    }
  }
  return new Map(
    links.map((l): [string, ConversationWorkerAnswer] => [
      l.sessionId,
      refused.has(l.sessionId)
        ? 'none'
        : workers
          ? workerReadingOf(workers.get(l.sessionId) ?? [])
          : 'unread'
    ])
  )
}

export const conversationWorkerHostDeps = (host: {
  workers?: ConversationWorkersHost
  bots?: ConversationBots
}) => ({
  workerActivities: (links: readonly ExternalConversationLink[]) =>
    conversationWorkerActivities(host, links),
  workerSubscriptions: {
    subscribeWorkers: (h: ConversationWorkersEventHandlers) =>
      host.workers?.subscribe?.(h) ?? (() => {}),
    subscribePtyExit: (id: string, fn: () => void) =>
      host.workers?.subscribePtyExit?.(id, fn) ?? (() => {})
  }
})

export const resolveConversationWorkerReading = (
  answer: ConversationWorkerAnswer,
  prior: { running: boolean; open: boolean; watch: ConversationWorkerWatch } | undefined
): { activity: ConversationWorkerActivity; watch: ConversationWorkerWatch } =>
  answer === 'unread'
    ? {
        activity: prior?.running ? 'unverifiable' : prior?.open ? 'idle' : 'none',
        watch: prior?.watch ?? EMPTY_WORKER_WATCH
      }
    : typeof answer === 'string'
      ? { activity: answer, watch: EMPTY_WORKER_WATCH }
      : { activity: answer.activity, watch: answer.watch ?? EMPTY_WORKER_WATCH }

const strSet = (vals: (string | null | undefined)[]) =>
  new Set(vals.filter((v): v is string => Boolean(v)))

function workerReadingOf(workers: readonly ConversationWorkerFact[]) {
  const running = workers.filter(sessionWorkerIsRunning)
  const activity: ConversationWorkerActivity = running.some(sessionWorkerIsWorking)
    ? 'working'
    : running.some((w) => w.state === 'unverifiable')
      ? 'unverifiable'
      : running.length > 0
        ? 'idle'
        : 'none'
  if (running.length === 0) {
    return { activity, watch: EMPTY_WORKER_WATCH }
  }
  const expires = running.flatMap((w) =>
    typeof w.statusExpiresAt === 'number' ? [w.statusExpiresAt] : []
  )
  return {
    activity,
    watch: {
      needsRemotePoll: running.some((w) => w.needsRemotePoll ?? w.host === 'remote'),
      paneKeys: strSet(running.map((w) => w.paneKey)),
      ptyIds: strSet(running.map((w) => w.ptyId)),
      chatSessionIds: strSet(running.map((w) => w.chatSessionId)),
      remoteHostIds: strSet(running.map((w) => w.remoteHostId)),
      ...(expires.length > 0 ? { statusExpiresAt: Math.min(...expires) } : {})
    }
  }
}
