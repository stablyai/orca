// Whether a chat conversation's orchestration workers still run, so its connector shows it working
// after the turn that started them ends.
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationBots } from './external-conversation-bots'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, type ConversationPane } from './external-conversation-types'
import {
  ConversationWorkerWatchIndex,
  EMPTY_WORKER_WATCH as EMPTY_WATCH,
  resolveWorkerReading,
  workerReadingOf,
  type ConversationWorkerActivity,
  type ConversationWorkerAnswer,
  type ConversationWorkerWatch,
  type ConversationWorkersEventHandlers,
  type ConversationWorkersHost
} from './external-conversation-worker-watches'
import {
  ConversationWorkerTimers,
  computeWorkerWindow
} from './external-conversation-worker-timers'

export type * from './external-conversation-worker-watches'
export {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS
} from './external-conversation-worker-timers'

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

type Tracked = {
  pane: ConversationPane
  sessionId: string
  running: boolean
  open: boolean
  timedOut: boolean
  since: number
  unverifiableSince: number | null
  watch: ConversationWorkerWatch
}

export type ConversationWorkersDeps = Pick<ConversationEventsDeps, 'setTimer' | 'now'> & {
  workerActivities: (
    links: readonly ExternalConversationLink[]
  ) => Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null>
  linkedFor: (paneKey: string) => LinkedConversation | null
  linkedForSession?: (sessionId: string) => readonly LinkedConversation[]
  subscribe?: (handlers: ConversationWorkersEventHandlers) => () => void
  subscribePtyExit?: (ptyId: string, onExit: () => void) => () => void
  emit: (event: ConversationEvent) => void
}

export type ConversationWorkersRead = 'turn-ended' | 'watch' | 'event' | 'reconnect' | 'poll'
type PendingCheck = { reasons: Set<ConversationWorkersRead>; settled: (() => void)[] }

export class ConversationWorkers {
  private readonly tracked = new Map<string, Tracked>()
  private readonly known = new Set<string>()
  private pending = new Map<string, PendingCheck>()
  private reading = false
  private readonly timers: ConversationWorkerTimers
  private readonly watches: ConversationWorkerWatchIndex
  private releaseSubscription: (() => void) | null = null
  private generation = 0

  constructor(private readonly deps: ConversationWorkersDeps) {
    this.timers = new ConversationWorkerTimers(deps)
    this.watches = new ConversationWorkerWatchIndex(deps.subscribePtyExit, (p) =>
      this.checkAffected(p, 'event')
    )
  }

  start(): () => void {
    if (!this.releaseSubscription && this.deps.subscribe) {
      this.releaseSubscription = this.deps.subscribe({
        ...this.watches.handlers(
          (id) => this.handleSessionWorkersChanged(id),
          (p, r) => this.checkAffected(p, r)
        ),
        onBotChanged: (ids) =>
          this.known.forEach((pane) => {
            const bot = this.deps.linkedFor(pane)?.link.bot
            if (bot && (!ids || ids.has(bot.botId))) {
              void this.check(pane, 'event')
            }
          })
      })
    }
    return () => this.stop()
  }

  runningOf = (paneKey: string) => this.tracked.get(paneKey)?.running
  isKnown = (paneKey: string) => this.known.has(paneKey)
  snapshotOf(paneKey: string): { workersRunning?: boolean } {
    const running = this.runningOf(paneKey)
    return running === undefined ? {} : { workersRunning: running }
  }
  stop(): void {
    this.releaseSubscription?.()
    this.releaseSubscription = null
  }

  check(paneKey: string, reason: ConversationWorkersRead): Promise<void> {
    if (!this.deps.linkedFor(paneKey)) {
      this.forget(paneKey)
      this.syncTimers()
      return Promise.resolve()
    }
    this.known.add(paneKey)
    return new Promise((resolve) => {
      const entry = this.pending.get(paneKey) ?? { reasons: new Set(), settled: [] }
      entry.reasons.add(reason)
      entry.settled.push(resolve)
      this.pending.set(paneKey, entry)
      if (!this.reading) {
        this.reading = true
        queueMicrotask(() => void this.readPending())
      }
    })
  }

  private handleSessionWorkersChanged(sessionId: string): void {
    const panes = new Set(
      (this.deps.linkedForSession?.(sessionId) ?? []).map((l) => l.link.paneKey)
    )
    this.watches.panesForSession(sessionId)?.forEach((p) => panes.add(p))
    this.checkAffected(panes, 'event')
  }

  private checkAffected(panes: ReadonlySet<string> | undefined, reason: ConversationWorkersRead) {
    panes?.forEach((p) => void this.check(p, reason))
  }

  private async readPending(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = this.pending
      this.pending = new Map()
      try {
        await this.read(batch)
      } catch (error) {
        console.warn('[connector] could not apply conversations’ workers', error)
        batch.forEach((e) => e.settled.forEach((r) => r()))
        this.syncTimers()
      }
    }
    this.reading = false
  }

  private async read(batch: Map<string, PendingCheck>): Promise<void> {
    const { generation } = this
    const linked = new Map<string, LinkedConversation>()
    for (const paneKey of batch.keys()) {
      const conversation = this.deps.linkedFor(paneKey)
      if (conversation) {
        linked.set(paneKey, conversation)
      } else {
        this.forget(paneKey)
      }
    }
    const dirty = this.watches.beginRead()
    let activities: ReadonlyMap<string, ConversationWorkerAnswer> | null | undefined
    try {
      activities =
        linked.size > 0
          ? await this.deps.workerActivities([...linked.values()].map(({ link }) => link))
          : null
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      activities = undefined
    } finally {
      this.watches.endRead(dirty)
    }
    for (const [paneKey, entry] of batch) {
      const current = this.deps.linkedFor(paneKey)
      const newer = this.pending.get(paneKey)
      if (generation !== this.generation || !current || !this.known.has(paneKey)) {
        if (!current) {
          this.forget(paneKey)
        }
        entry.settled.forEach((r) => r())
      } else if (newer) {
        entry.reasons.forEach((r) => newer.reasons.add(r))
        newer.settled.push(...entry.settled)
      } else {
        const answer =
          activities === undefined ? 'unread' : (activities?.get(current.link.sessionId) ?? null)
        if (answer !== null) {
          const r = resolveWorkerReading(answer, this.tracked.get(paneKey), this.deps.now())
          this.apply(paneKey, current, r.activity, r.watch, entry.reasons)
          if (this.watches.touched(paneKey, dirty)) {
            void this.check(paneKey, 'event')
          }
        }
        entry.settled.forEach((r) => r())
      }
    }
    this.syncTimers()
  }

  private apply(
    paneKey: string,
    linked: LinkedConversation,
    activity: ConversationWorkerActivity,
    watch: ConversationWorkerWatch,
    reasons: ReadonlySet<ConversationWorkersRead>
  ): void {
    const prior = this.tracked.get(paneKey)
    const state = computeWorkerWindow(activity, prior, reasons.has('turn-ended'), this.deps.now())
    const pane = conversationPane(linked.link, linked.workspace.worktreeId)
    const nextWatch = state.open ? watch : EMPTY_WATCH
    this.watches.setSession(paneKey, prior?.sessionId, linked.link.sessionId)
    this.watches.update(paneKey, nextWatch)
    const entry: Tracked = { pane, sessionId: linked.link.sessionId, ...state, watch: nextWatch }
    this.tracked.set(paneKey, entry)
    this.timers.setPane(paneKey, entry)
    const told = prior ? prior.running : reasons.has('watch') ? undefined : false
    if (state.running !== told) {
      this.deps.emit({ kind: 'workers', ...pane, running: state.running })
    }
  }

  drop(paneKey: string): void {
    this.known.delete(paneKey)
    this.forget(paneKey, false)
    this.syncTimers()
  }

  private forget(paneKey: string, emitStop = true): void {
    const tracked = this.tracked.get(paneKey)
    if (!tracked) {
      return
    }
    this.watches.setSession(paneKey, tracked.sessionId, null)
    this.watches.update(paneKey, EMPTY_WATCH)
    this.tracked.delete(paneKey)
    this.timers.setPane(paneKey, null)
    if (emitStop && tracked.running) {
      this.deps.emit({ kind: 'workers', ...tracked.pane, running: false })
    }
  }

  watched(conversations: readonly { paneKey: string; activeAt: number }[]): void {
    const since = this.deps.now() - CONNECTOR_CLIENT_LIMITS.snapshotActiveWindowMs
    for (const { paneKey, activeAt } of conversations) {
      if (activeAt >= since && !this.isKnown(paneKey)) {
        void this.check(paneKey, 'watch')
      }
    }
  }

  clear(): void {
    this.generation++
    this.timers.clear()
    this.watches.clear()
    this.tracked.clear()
    this.known.clear()
    this.pending.forEach((e) => e.settled.forEach((r) => r()))
    this.pending.clear()
  }

  private readonly onDeadlineExpired = () => {
    for (const paneKey of this.timers.deadlines.takeDue(this.deps.now())) {
      const t = this.tracked.get(paneKey)
      if (!t?.open) {
        continue
      }
      this.watches.update(paneKey, EMPTY_WATCH)
      const next = { ...t, open: false, running: false, timedOut: true, watch: EMPTY_WATCH }
      this.tracked.set(paneKey, next)
      this.timers.setPane(paneKey, null)
      if (t.running) {
        this.deps.emit({ kind: 'workers', ...t.pane, running: false })
      }
    }
    this.syncTimers()
  }

  private readonly onStatusStale = () => {
    this.timers.stalenesses.takeDue(this.deps.now()).forEach((p) => void this.check(p, 'event'))
    this.syncTimers()
  }

  private syncTimers(): void {
    this.timers.syncDeadlines(this.onDeadlineExpired, this.onStatusStale)
    this.timers.syncRemotePoll(this.watches.remotePollPanes.size > 0, () =>
      this.checkAffected(this.watches.remotePollPanes, 'poll')
    )
  }
}
