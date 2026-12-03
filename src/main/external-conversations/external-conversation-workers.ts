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
import { ConversationWorkerWatchIndex } from './external-conversation-worker-watches'
import {
  ConversationWorkerTimers,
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
      this.releaseSubscription = this.deps.subscribeWorkers({
        onSessionWorkersChanged: (sessionId) => this.handleSessionWorkersChanged(sessionId),
        onPaneChanged: (paneKey) => this.checkAffected(this.watches.panes.get(paneKey), 'event'),
        onChatSessionChanged: (chatSessionId) =>
          this.checkAffected(this.watches.chats.get(chatSessionId), 'event'),
        onRemoteHostReconnected: (hostId) =>
          this.checkAffected(this.watches.remoteHosts.get(hostId), 'reconnect'),
        isWatchingPane: (paneKey) => this.watches.panes.has(paneKey),
        isWatchingChatSession: (chatSessionId) => this.watches.chats.has(chatSessionId)
      })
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
    const paneKeys = new Set<string>()
    for (const linked of this.deps.linkedForSession?.(sessionId) ?? []) {
      paneKeys.add(linked.link.paneKey)
    }
    for (const [paneKey, tracked] of this.tracked) {
      if (tracked.sessionId === sessionId) {
        paneKeys.add(paneKey)
      }
    }
    for (const paneKey of paneKeys) {
      void this.check(paneKey, 'event')
    }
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
    let activities: ReadonlyMap<string, ConversationWorkerAnswer> | null | undefined
    try {
      activities =
        linked.size > 0
          ? await this.deps.workerActivities([...linked.values()].map(({ link }) => link))
          : null
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      activities = undefined
    }
    for (const [paneKey, entry] of batch) {
      const conversation = linked.get(paneKey)
      const newer = this.pending.get(paneKey)
      if (generation !== this.generation || !conversation) {
        settle(entry)
      } else if (newer) {
        for (const reason of entry.reasons) {
          newer.reasons.add(reason)
        }
        newer.settled.push(...entry.settled)
      } else {
        const answer =
          activities === undefined
            ? 'unread'
            : (activities?.get(conversation.link.sessionId) ?? null)
        if (answer !== null) {
          const reading = resolveConversationWorkerReading(answer, this.tracked.get(paneKey))
          this.apply(paneKey, conversation, reading.activity, reading.watch, entry.reasons)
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
    const now = this.deps.now()
    const prior = this.tracked.get(paneKey)
    const restartWindow = reasons.has('turn-ended') || !prior || (!prior.open && !prior.timedOut)
    const since = restartWindow ? now : prior.since
    const unverifiableSince =
      activity === 'unverifiable' ? (restartWindow ? now : (prior?.unverifiableSince ?? now)) : null
    const expired =
      activity !== 'none' && workerDeadlineExpired({ open: true, since, unverifiableSince }, now)
    const open = activity !== 'none' && !expired
    const running = open && activity !== 'idle'
    const timedOut = activity === 'none' ? false : expired
    const pane = conversationPane(linked.link, linked.workspace.worktreeId)
    const nextWatch = open ? watch : EMPTY_WORKER_WATCH
    this.watches.update(paneKey, prior?.watch, nextWatch)
    this.tracked.set(paneKey, {
      pane,
      sessionId: linked.link.sessionId,
      running,
      open,
      timedOut,
      since,
      unverifiableSince,
      watch: nextWatch
    })
    const told = prior ? prior.running : reasons.has('watch') ? undefined : false
    if (running !== told) {
      this.deps.emit({ kind: 'workers', ...pane, running })
    }
  }

  private forget(paneKey: string): void {
    this.removeTracked(paneKey, true)
  }

  /** Drops tracking for a conversation already announced as unlinked without emitting a workers event. */
  drop(paneKey: string): void {
    this.known.delete(paneKey)
    this.removeTracked(paneKey, false)
  }

  private removeTracked(paneKey: string, emitStop: boolean): void {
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
      () => this.checkAffected(this.watches.remotePollPanes, 'poll')
    )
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
