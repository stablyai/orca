import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationBots } from './external-conversation-bots'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, type ConversationPane } from './external-conversation-types'
import {
  WorkerWatchIndex,
  workerReadingOf,
  type ConversationWorkerAnswer,
  type ConversationWorkersHost,
  type WorkerSignal,
  type WorkerSubscriptions,
  type WorkerSurface
} from './external-conversation-worker-watches'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  createWorkerTimerQueue
} from './external-conversation-worker-timers'

export type { ConversationWorkersHost } from './external-conversation-worker-watches'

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
  const read = [...new Set(links.map((link) => link.sessionId))].filter((id) => !refused.has(id))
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
    links.map(({ sessionId }) => [
      sessionId,
      refused.has(sessionId)
        ? workerReadingOf([])
        : workers
          ? workerReadingOf(workers.get(sessionId) ?? [])
          : 'unread'
    ])
  )
}

type WatchKey = WorkerSignal | WorkerSurface
type Reason = 'turn-ended' | 'watch' | 'event'
type Pending = { entry: Tracked; turnEnded: boolean }
type Tracked = {
  pane: ConversationPane
  session: string
  base: ReadonlySet<WatchKey>
  watches: ReadonlySet<WatchKey>
  running?: boolean
  initialWatch: boolean
  open: boolean
  since: number
  unverifiableSince: number | null
  completion?: { promise: Promise<void>; resolve: () => void }
}

export type ConversationWorkersDeps = Pick<ConversationEventsDeps, 'setTimer' | 'now'> &
  WorkerSubscriptions & {
    workerActivities: (
      links: readonly ExternalConversationLink[]
    ) => ReturnType<typeof conversationWorkerActivities>
    linkedFor: (paneKey: string) => LinkedConversation | null
    emit: (event: ConversationEvent) => void
  }

export class ConversationWorkers {
  private readonly tracked = new Map<string, Tracked>()
  private pending = new Map<string, Pending>()
  private reading = false
  private readonly watches: WorkerWatchIndex
  private readonly deadlines
  private readonly stalenesses

  constructor(private readonly deps: ConversationWorkersDeps) {
    this.deadlines = createWorkerTimerQueue(deps, () => this.expire())
    this.stalenesses = createWorkerTimerQueue(deps, () => this.recheckStale())
    this.watches = new WorkerWatchIndex(deps.watchSurface, this.wake)
  }

  private readonly wake = (key: WatchKey) =>
    this.watches.panes(key)?.forEach((pane) => this.enqueue(pane, 'event'))

  start = () => this.deps.subscribe?.(this.wake) ?? (() => {})

  runningOf = (paneKey: string) => this.tracked.get(paneKey)?.running

  snapshotOf(paneKey: string): { workersRunning?: boolean } {
    const running = this.runningOf(paneKey)
    return running === undefined ? {} : { workersRunning: running }
  }

  check(paneKey: string, reason: 'turn-ended'): Promise<void> {
    const entry = this.enqueue(paneKey, reason)
    return entry ? (entry.completion ??= Promise.withResolvers<void>()).promise : Promise.resolve()
  }

  private enqueue(paneKey: string, reason: Reason): Tracked | undefined {
    const linked = this.deps.linkedFor(paneKey)
    let entry = this.tracked.get(paneKey)
    if (entry && entry.session !== linked?.link.sessionId) {
      this.remove(paneKey, entry)
      entry = undefined
    }
    if (!linked) {
      return undefined
    }
    const { link, workspace } = linked
    if (!entry) {
      const base = new Set<WatchKey>([`session:${link.sessionId}`])
      if (link.bot) {
        base.add(`bot:${link.bot.botId}`)
      }
      entry = {
        pane: conversationPane(link, workspace.worktreeId),
        session: link.sessionId,
        base,
        watches: base,
        initialWatch: reason === 'watch',
        since: this.deps.now(),
        open: false,
        unverifiableSince: null
      }
      this.watches.update(paneKey, new Set(), base)
      this.tracked.set(paneKey, entry)
    }
    if (!this.pending.has(paneKey) || reason === 'turn-ended') {
      this.pending.set(paneKey, { entry, turnEnded: reason === 'turn-ended' })
    }
    if (!this.reading) {
      this.reading = true
      queueMicrotask(() => void this.drain())
    }
    return entry
  }

  private async drain(): Promise<void> {
    while (this.pending.size) {
      const batch = this.pending
      this.pending = new Map()
      try {
        await this.read(batch)
      } catch (error) {
        console.warn('[connector] could not apply conversations’ workers', error)
        batch.forEach(({ entry }) => this.finish(entry))
      }
      this.syncTimers()
    }
    this.reading = false
  }

  private async read(batch: ReadonlyMap<string, Pending>): Promise<void> {
    const links: ExternalConversationLink[] = []
    for (const [pane, { entry }] of batch) {
      const link = this.deps.linkedFor(pane)?.link
      if (link?.sessionId === entry.session) {
        links.push(link)
      }
    }
    let answers: ReadonlyMap<string, ConversationWorkerAnswer> | null
    try {
      answers = links.length > 0 ? await this.deps.workerActivities(links) : null
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      answers = new Map(links.map(({ sessionId }) => [sessionId, 'unread']))
    }
    for (const [pane, { entry, turnEnded }] of batch) {
      if (this.tracked.get(pane) !== entry) {
        continue
      }
      if (this.deps.linkedFor(pane)?.link.sessionId !== entry.session) {
        this.remove(pane, entry)
        continue
      }
      const next = this.pending.get(pane)
      if (next) {
        next.turnEnded ||= turnEnded
        continue
      }
      const answer = answers?.get(entry.session)
      if (answer && this.apply(pane, entry, answer, turnEnded)) {
        // Reconcile after attaching newly discovered phase and exit subscriptions.
        this.enqueue(pane, turnEnded ? 'turn-ended' : 'event')
        continue
      }
      this.finish(entry)
    }
  }

  private apply(
    pane: string,
    entry: Tracked,
    answer: ConversationWorkerAnswer,
    turnEnded: boolean
  ): boolean {
    const now = this.deps.now()
    const unread = answer === 'unread'
    if (turnEnded) {
      entry.since = now
    }
    entry.unverifiableSince =
      unread || answer.activity === 'unverifiable' ? (entry.unverifiableSince ?? now) : null
    const deadline = Math.min(
      entry.since + CONVERSATION_WORKERS_MAX_RUNNING_MS,
      (entry.unverifiableSince ?? Infinity) + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    )
    entry.open = now < deadline && (unread || answer.activity !== 'none')
    const watches = !entry.open
      ? entry.base
      : unread
        ? entry.watches
        : new Set([...entry.base, ...answer.watches])
    const attached = this.watches.update(pane, entry.watches, watches)
    entry.watches = watches
    const staleAt = unread ? undefined : (answer.statusExpiresAt ?? undefined)
    const retry = unread || answer.needsRemotePoll || (staleAt ?? Infinity) <= now
    this.deadlines.set(pane, entry.open ? deadline : undefined)
    this.stalenesses.set(
      pane,
      entry.open ? (retry ? now + CONVERSATION_WORKERS_POLL_MS : staleAt) : undefined
    )
    const running = entry.open && (unread ? entry.running : answer.activity !== 'idle')
    if (!attached && running !== undefined) {
      this.publish(entry, running)
    }
    return attached
  }

  private publish(entry: Tracked, running: boolean): void {
    const prior = entry.running ?? (entry.initialWatch ? undefined : false)
    entry.running = running
    entry.initialWatch = false
    if (prior !== running) {
      const linked = this.deps.linkedFor(entry.pane.paneKey)
      if (linked?.link.sessionId === entry.session) {
        entry.pane = conversationPane(linked.link, linked.workspace.worktreeId)
      }
      this.deps.emit({ kind: 'workers', ...entry.pane, running })
    }
  }

  private finish(entry: Tracked): void {
    entry.completion?.resolve()
    entry.completion = undefined
  }

  private remove(pane: string, entry: Tracked): void {
    this.finish(entry)
    this.tracked.delete(pane)
    this.pending.delete(pane)
    this.watches.update(pane, entry.watches, new Set())
    this.deadlines.set(pane, undefined)
    this.stalenesses.set(pane, undefined)
    if (entry.running) {
      this.publish(entry, false)
    }
  }

  drop(pane: string): void {
    const entry = this.tracked.get(pane)
    if (entry) {
      this.remove(pane, entry)
      this.syncTimers()
    }
  }

  watched(conversations: readonly { paneKey: string; activeAt: number }[]): void {
    const since = this.deps.now() - CONNECTOR_CLIENT_LIMITS.snapshotActiveWindowMs
    for (const { paneKey, activeAt } of conversations) {
      if (activeAt >= since && !this.tracked.has(paneKey)) {
        this.enqueue(paneKey, 'watch')
      }
    }
  }

  clear(): void {
    this.tracked.forEach((entry) => this.finish(entry))
    this.tracked.clear()
    this.pending.clear()
    this.watches.clear()
    this.deadlines.clear()
    this.stalenesses.clear()
  }

  private readonly expire = (): void => {
    for (const pane of this.deadlines.takeDue(this.deps.now())) {
      const entry = this.tracked.get(pane)
      if (entry?.open) {
        entry.open = false
        this.watches.update(pane, entry.watches, entry.base)
        entry.watches = entry.base
        this.stalenesses.set(pane, undefined)
        this.publish(entry, false)
      }
    }
    this.syncTimers()
  }

  private readonly recheckStale = (): void => {
    this.stalenesses.takeDue(this.deps.now()).forEach((pane) => this.enqueue(pane, 'event'))
    this.syncTimers()
  }

  private syncTimers(): void {
    this.deadlines.sync()
    this.stalenesses.sync()
  }
}
