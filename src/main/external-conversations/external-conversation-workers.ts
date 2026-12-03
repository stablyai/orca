// Whether a chat conversation's orchestration workers still run, so its connector shows it working
// after the turn that started them ends.
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, type ConversationPane } from './external-conversation-types'
import {
  EMPTY_WORKER_WATCH,
  resolveConversationWorkerReading,
  type ConversationWorkerActivity,
  type ConversationWorkerAnswer,
  type ConversationWorkerWatch,
  type ConversationWorkersEventHandlers
} from './external-conversation-workers-contract'
import { ConversationWorkerWatchIndex, watchTouched } from './external-conversation-worker-watches'
import {
  ConversationWorkerTimers,
  computeWorkerWindow,
  workerDeadlineExpired
} from './external-conversation-worker-timers'

export * from './external-conversation-workers-contract'
export {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS
} from './external-conversation-worker-timers'

type Tracked = {
  pane: ConversationPane
  sessionId: string
  running: boolean
  open: boolean
  // Cleared by a timeout without settling the worker; only a new turn or clean exit resets it.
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
  subscribeWorkers?: (handlers: ConversationWorkersEventHandlers) => () => void
  subscribePtyExit?: (ptyId: string, onExit: () => void) => () => void
  emit: (event: ConversationEvent) => void
}

export type ConversationWorkersRead = 'turn-ended' | 'watch' | 'event' | 'reconnect' | 'poll'

type PendingCheck = { reasons: Set<ConversationWorkersRead>; settled: (() => void)[] }

/**
 * Tells a `workers` event whenever a chat conversation's running state changes. Updates are driven
 * by lifecycle events, startup/reconnect reconciliation, and one-shot deadline timers, with a
 * scoped fallback poll only for open workers on remote hosts lacking push notices.
 */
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
    this.watches = new ConversationWorkerWatchIndex(deps.subscribePtyExit, (panes) =>
      this.checkAffected(panes, 'event')
    )
  }

  /** Subscribe to host worker lifecycle feeds before the initial reconciliation read. */
  start(): () => void {
    if (!this.releaseSubscription && this.deps.subscribeWorkers) {
      this.releaseSubscription = this.deps.subscribeWorkers(
        this.watches.handlers(
          (sessionId) => this.handleSessionWorkersChanged(sessionId),
          (panes, reason) => this.checkAffected(panes, reason)
        )
      )
    }
    return () => this.stop()
  }

  stop(): void {
    this.releaseSubscription?.()
    this.releaseSubscription = null
  }

  runningOf(paneKey: string): boolean | undefined {
    return this.tracked.get(paneKey)?.running
  }

  snapshotOf(paneKey: string): { workersRunning?: boolean } {
    const running = this.runningOf(paneKey)
    return running === undefined ? {} : { workersRunning: running }
  }

  isKnown(paneKey: string): boolean {
    return this.known.has(paneKey)
  }

  check(paneKey: string, reason: ConversationWorkersRead): Promise<void> {
    if (!this.deps.linkedFor(paneKey)) {
      this.forget(paneKey)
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
    const paneKeys = new Set(
      (this.deps.linkedForSession?.(sessionId) ?? []).map((l) => l.link.paneKey)
    )
    for (const [paneKey, tracked] of this.tracked) {
      if (tracked.sessionId === sessionId) {
        paneKeys.add(paneKey)
      }
    }
    this.checkAffected(paneKeys, 'event')
  }

  private checkAffected(
    creatorPaneKeys: ReadonlySet<string> | undefined,
    reason: ConversationWorkersRead
  ): void {
    for (const paneKey of creatorPaneKeys ?? []) {
      void this.check(paneKey, reason)
    }
  }

  private async readPending(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = this.pending
      this.pending = new Map()
      try {
        await this.read(batch)
      } catch (error) {
        console.warn('[connector] could not apply conversations’ workers', error)
        for (const entry of batch.values()) {
          settle(entry)
        }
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
        settle(entry)
      } else if (newer) {
        for (const reason of entry.reasons) {
          newer.reasons.add(reason)
        }
        newer.settled.push(...entry.settled)
      } else {
        const answer =
          activities === undefined ? 'unread' : (activities?.get(current.link.sessionId) ?? null)
        if (answer !== null) {
          const reading = resolveConversationWorkerReading(answer, this.tracked.get(paneKey))
          this.apply(paneKey, current, reading.activity, reading.watch, entry.reasons)
          if (watchTouched(this.tracked.get(paneKey)?.watch, dirty)) {
            void this.check(paneKey, 'event')
          }
        }
        settle(entry)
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
    const nextWatch = state.open ? watch : EMPTY_WORKER_WATCH
    this.watches.update(paneKey, prior?.watch, nextWatch)
    this.tracked.set(paneKey, {
      pane,
      sessionId: linked.link.sessionId,
      ...state,
      watch: nextWatch
    })
    const told = prior ? prior.running : reasons.has('watch') ? undefined : false
    if (state.running !== told) {
      this.deps.emit({ kind: 'workers', ...pane, running: state.running })
    }
  }

  /** Drops tracking for an unlinked conversation without emitting a workers event. */
  drop(paneKey: string): void {
    this.known.delete(paneKey)
    this.forget(paneKey, false)
  }

  private forget(paneKey: string, emitStop = true): void {
    const tracked = this.tracked.get(paneKey)
    if (!tracked) {
      return
    }
    this.watches.update(paneKey, tracked.watch, EMPTY_WORKER_WATCH)
    this.tracked.delete(paneKey)
    if (emitStop && tracked.running) {
      this.deps.emit({ kind: 'workers', ...tracked.pane, running: false })
    }
    this.syncTimers()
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
    for (const entry of this.pending.values()) {
      settle(entry)
    }
    this.pending.clear()
  }

  private syncTimers(): void {
    this.timers.sync(
      this.tracked.values(),
      this.watches.remotePollPanes.size > 0,
      () => this.expireDeadlines(),
      () => this.recheckStaleStatuses(),
      () => this.checkAffected(this.watches.remotePollPanes, 'poll')
    )
  }

  private recheckStaleStatuses(): void {
    const now = this.deps.now()
    for (const [paneKey, tracked] of this.tracked) {
      if (tracked.open && (tracked.watch.statusExpiresAt ?? Infinity) <= now) {
        void this.check(paneKey, 'event')
      }
    }
  }

  // Expiry clears connector presence without settling the worker or polling the host.
  private expireDeadlines(): void {
    const now = this.deps.now()
    for (const [paneKey, tracked] of this.tracked) {
      if (!tracked.open || !workerDeadlineExpired(tracked, now)) {
        continue
      }
      this.watches.update(paneKey, tracked.watch, EMPTY_WORKER_WATCH)
      this.tracked.set(paneKey, {
        ...tracked,
        open: false,
        running: false,
        timedOut: true,
        watch: EMPTY_WORKER_WATCH
      })
      if (tracked.running) {
        this.deps.emit({ kind: 'workers', ...tracked.pane, running: false })
      }
    }
    this.syncTimers()
  }
}

function settle(entry: PendingCheck): void {
  entry.settled.forEach((resolve) => resolve())
}
