// Worker watch types, reading projection, reverse indexes, and incremental PTY exit subscriptions.
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import { CONVERSATION_WORKERS_POLL_MS } from './external-conversation-worker-timers'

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
  onBotChanged?: (botIds: ReadonlySet<string> | null) => void
  noteDirtyPane?: (paneKey: string) => void
  noteDirtyChatSession?: (chatSessionId: string) => void
  isReading?: () => boolean
  isWatchingPane: (paneKey: string) => boolean
  isWatchingChatSession: (chatSessionId: string) => boolean
  setUnwatchListener?: (listener: ((kind: 'pane' | 'chat', key: string) => void) | null) => void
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
const strSet = (vals: (string | null | undefined)[]) =>
  new Set(vals.filter((v): v is string => Boolean(v)))

export function workerReadingOf(workers: readonly ConversationWorkerFact[]) {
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

export class ConversationWorkerWatchIndex {
  private readonly index = new Map<string, Set<string>>()
  private readonly keysByPane = new Map<string, Set<string>>()
  readonly remotePollPanes = new Set<string>()
  private readonly ptyUnsubs = new Map<string, () => void>()
  private dirty: Set<string> | null = null
  private onUnwatch: ((kind: 'pane' | 'chat', key: string) => void) | null = null

  constructor(
    private readonly subscribePtyExit:
      | ((ptyId: string, onExit: () => void) => () => void)
      | undefined,
    private readonly onPtyExited: (creatorPaneKeys: ReadonlySet<string> | undefined) => void
  ) {}

  beginRead = (): Set<string> => (this.dirty = new Set())
  endRead = (d: Set<string>) => {
    if (this.dirty === d) {
      this.dirty = null
    }
  }
  panesForSession = (sessionId: string): ReadonlySet<string> | undefined =>
    this.index.get(`s:${sessionId}`)
  touched = (paneKey: string, d: Set<string>) =>
    [...(this.keysByPane.get(paneKey) ?? [])].some((k) => d.has(k))

  handlers(
    onSessionWorkersChanged: (sessionId: string) => void,
    checkAffected: (panes: ReadonlySet<string> | undefined, reason: 'event' | 'reconnect') => void
  ): ConversationWorkersEventHandlers {
    const touch = (prefix: string, reason: 'event' | 'reconnect') => (raw: string) => {
      this.dirty?.add(prefix + raw)
      checkAffected(this.index.get(prefix + raw), reason)
    }
    return {
      onSessionWorkersChanged,
      onPaneChanged: touch('p:', 'event'),
      onChatSessionChanged: touch('c:', 'event'),
      onRemoteHostReconnected: touch('h:', 'reconnect'),
      noteDirtyPane: (k) => this.dirty?.add(`p:${k}`),
      noteDirtyChatSession: (k) => this.dirty?.add(`c:${k}`),
      isReading: () => this.dirty !== null,
      isWatchingPane: (k) => this.index.has(`p:${k}`),
      isWatchingChatSession: (k) => this.index.has(`c:${k}`),
      setUnwatchListener: (fn) => {
        this.onUnwatch = fn
      }
    }
  }

  setSession(paneKey: string, prev: string | undefined, next: string | null): void {
    if (prev === next) {
      return
    }
    const prevSet = prev ? this.index.get(`s:${prev}`) : null
    if (prev && prevSet && prevSet.delete(paneKey) && prevSet.size === 0) {
      this.index.delete(`s:${prev}`)
    }
    if (next) {
      const k = `s:${next}`
      ;(this.index.get(k) ?? this.index.set(k, new Set()).get(k)!).add(paneKey)
    }
  }

  update(paneKey: string, next: ConversationWorkerWatch): void {
    const prevKeys = this.keysByPane.get(paneKey) ?? EMPTY_SET
    const nextKeys = new Set<string>([
      ...[...next.paneKeys].map((k) => `p:${k}`),
      ...[...next.chatSessionIds].map((k) => `c:${k}`),
      ...[...next.ptyIds].map((k) => `t:${k}`),
      ...[...next.remoteHostIds].map((k) => `h:${k}`)
    ])
    for (const k of prevKeys) {
      const set = nextKeys.has(k) ? null : this.index.get(k)
      if (set && set.delete(paneKey) && set.size === 0) {
        this.index.delete(k)
        if (k.startsWith('t:')) {
          const id = k.slice(2)
          this.ptyUnsubs.get(id)?.()
          this.ptyUnsubs.delete(id)
        } else if (k.startsWith('p:') || k.startsWith('c:')) {
          this.onUnwatch?.(k.startsWith('p:') ? 'pane' : 'chat', k.slice(2))
        }
      }
    }
    for (const k of nextKeys) {
      if (!prevKeys.has(k)) {
        const existed = this.index.has(k)
        ;(this.index.get(k) ?? this.index.set(k, new Set()).get(k)!).add(paneKey)
        if (!existed && k.startsWith('t:')) {
          this.subscribePty(k.slice(2))
        }
      }
    }
    if (nextKeys.size > 0) {
      this.keysByPane.set(paneKey, nextKeys)
    } else {
      this.keysByPane.delete(paneKey)
    }
    this.remotePollPanes[next.needsRemotePoll ? 'add' : 'delete'](paneKey)
  }

  clear(): void {
    this.dirty = null
    this.ptyUnsubs.forEach((u) => u())
    this.ptyUnsubs.clear()
    this.index.clear()
    this.keysByPane.clear()
    this.remotePollPanes.clear()
  }

  private subscribePty(ptyId: string): void {
    if (!this.subscribePtyExit || this.ptyUnsubs.has(ptyId)) {
      return
    }
    let sync = false
    let reg = false
    const unsub = this.subscribePtyExit(ptyId, () => {
      sync ||= !reg
      this.onPtyExited(this.index.get(`t:${ptyId}`))
    })
    reg = true
    if (sync) {
      unsub()
    } else {
      this.ptyUnsubs.set(ptyId, unsub)
    }
  }
}

export const resolveWorkerReading = (
  answer: ConversationWorkerAnswer,
  prior: { running: boolean; open: boolean; watch: ConversationWorkerWatch } | undefined,
  now: number
): { activity: ConversationWorkerActivity; watch: ConversationWorkerWatch } =>
  answer === 'unread'
    ? {
        activity: prior?.running ? 'unverifiable' : prior?.open ? 'idle' : 'none',
        watch: prior
          ? {
              ...prior.watch,
              statusExpiresAt:
                prior.running && !prior.watch.needsRemotePoll
                  ? now + CONVERSATION_WORKERS_POLL_MS
                  : null
            }
          : EMPTY_WORKER_WATCH
      }
    : typeof answer === 'string'
      ? { activity: answer, watch: EMPTY_WORKER_WATCH }
      : { activity: answer.activity, watch: answer.watch ?? EMPTY_WORKER_WATCH }
