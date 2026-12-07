// Whether a chat conversation's orchestration workers still run, so its connector shows it working
// after the turn that started them ends.
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../shared/orchestration-session-workers'
import type { ConversationBots } from './external-conversation-bots'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, type ConversationPane } from './external-conversation-types'

export type ConversationWorkerActivity = 'working' | 'unverifiable' | 'idle' | 'none'
export type ConversationWorkerCounts = { open: number; active: number }
export type ConversationWorkerState = ConversationWorkerCounts & {
  activity: ConversationWorkerActivity
}
type WorkerActivityFact = Pick<
  OrchestrationSessionWorker,
  'state' | 'activity' | 'pendingQuestion' | 'backgroundWait'
>

export type ConversationWorkersHost = {
  read: (
    sessionIds: readonly string[]
  ) => Promise<ReadonlyMap<string, readonly WorkerActivityFact[]>>
}

/** A conversation's worker state as one read found it; `unread` where that read failed. */
export type ConversationWorkerAnswer = ConversationWorkerState | 'unread'

const NONE_WORKERS: ConversationWorkerState = { activity: 'none', open: 0, active: 0 }
const isSkippedLink = (link: ExternalConversationLink, bots?: ConversationBots): boolean =>
  link.bot?.kind === 'bot-chat' || Boolean(link.bot && bots?.refusal(link.bot.botId))

/** Each conversation's worker state, by session id, in one read; Home chat links and paused or
 *  removed entries report no workers. Null where none can be read. */
export async function conversationWorkerActivities(
  host: { workers?: ConversationWorkersHost; bots?: ConversationBots },
  links: readonly ExternalConversationLink[]
): Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null> {
  if (!host.workers) {
    return null
  }
  const skipped = new Set(
    links.flatMap((link) => (isSkippedLink(link, host.bots) ? [link.sessionId] : []))
  )
  const read = links.flatMap((link) => (skipped.has(link.sessionId) ? [] : [link.sessionId]))
  let workers: ReadonlyMap<string, readonly WorkerActivityFact[]> | null = new Map()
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
      skipped.has(link.sessionId)
        ? NONE_WORKERS
        : workers
          ? workerStateOf(workers.get(link.sessionId) ?? [])
          : 'unread'
    ])
  )
}

const workerIsActive = (worker: WorkerActivityFact): boolean =>
  sessionWorkerIsWorking(worker) ||
  (worker.state === 'working' && worker.backgroundWait !== undefined)

function workerStateOf(workers: readonly WorkerActivityFact[]): ConversationWorkerState {
  const running = workers.filter(sessionWorkerIsRunning)
  const open = running.length
  const active = running.filter(workerIsActive).length
  const activity: ConversationWorkerActivity =
    active > 0
      ? 'working'
      : running.some((worker) => worker.state === 'unverifiable')
        ? 'unverifiable'
        : open > 0
          ? 'idle'
          : 'none'
  return { activity, open, active }
}

// While some run, how often their end is looked for.
export const CONVERSATION_WORKERS_POLL_MS = 10_000
// A worker that never settles cannot keep a conversation working past this after the bot's last turn.
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
// Lost contact is no exit, but a host that never answers again cannot hold the conversation either.
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

type Tracked = {
  pane: ConversationPane
  running: boolean
  // Open dispatches are polled on: an idle worker can resume without a turn of this conversation's.
  open: number
  active: number
  // The last turn end, or the first read when none was seen; bounds a running state.
  since: number
  unverifiableSince: number | null
}

export type ConversationWorkersDeps = Pick<ConversationEventsDeps, 'setTimer' | 'now'> & {
  /** What the workers each of these chat conversations started are doing, by session id, in one
   *  read; null where none can be read. */
  workerActivities: (
    links: readonly ExternalConversationLink[]
  ) => Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null>
  linkedFor: (paneKey: string) => LinkedConversation | null
  emit: (event: ConversationEvent) => void
}

/**
 * Why a chat's workers are read: its turn ended (which restarts the running bound), a watch began
 * (whose first read is told even when none runs, since an earlier process may have told otherwise),
 * or a poll while some run.
 */
export type ConversationWorkersRead = 'turn-ended' | 'watch' | 'poll'

/** A pane's checks waiting for the next read; each resolves once a read begun after it applies. */
type PendingCheck = { reasons: Set<ConversationWorkersRead>; settled: (() => void)[] }

/**
 * Tells a `workers` event whenever a chat conversation's running state changes. Checks wait for one
 * read of every conversation asked about, and one read runs at a time, so a poll of many
 * conversations is a single read off the runtime's thread rather than one per conversation.
 */
export class ConversationWorkers {
  private readonly tracked = new Map<string, Tracked>()
  // Read before, or being read now.
  private readonly known = new Set<string>()
  private pending = new Map<string, PendingCheck>()
  // A read is queued or in flight; checks made meanwhile join the next one.
  private reading = false
  private poll: { cancel: () => void } | null = null
  // A clear outdates reads still in flight.
  private generation = 0

  constructor(private readonly deps: ConversationWorkersDeps) {}

  /** Undefined before its first read. */
  runningOf(paneKey: string): boolean | undefined {
    return this.tracked.get(paneKey)?.running
  }

  /** A snapshot entry's workers fields, absent before the first read. */
  snapshotOf(paneKey: string): { workersRunning?: boolean; workers?: ConversationWorkerCounts } {
    const tracked = this.tracked.get(paneKey)
    return tracked === undefined
      ? {}
      : {
          workersRunning: tracked.running,
          workers: { open: tracked.open, active: tracked.active }
        }
  }

  /** Read before, or being read now. */
  isKnown(paneKey: string): boolean {
    return this.known.has(paneKey)
  }

  check(paneKey: string, reason: ConversationWorkersRead): Promise<void> {
    const linked = this.deps.linkedFor(paneKey)
    if (!linked || linked.link.bot?.kind === 'bot-chat') {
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
        // Checks made in the same turn, as a poll's, share one read.
        queueMicrotask(() => void this.readPending())
      }
    })
  }

  private async readPending(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = this.pending
      this.pending = new Map()
      try {
        await this.read(batch)
      } catch (error) {
        // One failed apply must not wedge every later check behind it.
        console.warn('[connector] could not apply conversations’ workers', error)
        for (const entry of batch.values()) {
          settle(entry)
        }
        this.schedule()
      }
    }
    this.reading = false
  }

  private async read(batch: Map<string, PendingCheck>): Promise<void> {
    const { generation } = this
    const linked = new Map<string, LinkedConversation>()
    for (const paneKey of batch.keys()) {
      const conversation = this.deps.linkedFor(paneKey)
      if (conversation && conversation.link.bot?.kind !== 'bot-chat') {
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
        // Only a pane's newest read applies; it keeps what this one was asked for.
        for (const reason of entry.reasons) {
          newer.reasons.add(reason)
        }
        newer.settled.push(...entry.settled)
      } else {
        const answer =
          activities === undefined
            ? 'unread'
            : (activities?.get(conversation.link.sessionId) ?? null)
        const state = answer === 'unread' ? this.unreadState(paneKey) : answer
        if (state !== null) {
          this.apply(paneKey, conversation, state, entry.reasons)
        }
        settle(entry)
      }
    }
    this.schedule()
  }

  // An unread answer is no exit: open counts stay, under the out-of-contact bound.
  private unreadState(paneKey: string): ConversationWorkerState {
    const known = this.tracked.get(paneKey)
    if (!known || known.open === 0) {
      return NONE_WORKERS
    }
    return {
      activity: known.running ? 'unverifiable' : 'idle',
      open: known.open,
      active: 0
    }
  }

  private apply(
    paneKey: string,
    linked: LinkedConversation,
    state: ConversationWorkerState,
    reasons: ReadonlySet<ConversationWorkersRead>
  ): void {
    const now = this.deps.now()
    const prior = this.tracked.get(paneKey)
    const since = reasons.has('turn-ended') || !prior ? now : prior.since
    const unverifiableSince =
      state.activity === 'unverifiable' ? (prior?.unverifiableSince ?? now) : null
    const withinBounds =
      state.open > 0 &&
      now - since < CONVERSATION_WORKERS_MAX_RUNNING_MS &&
      (unverifiableSince === null ||
        now - unverifiableSince < CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
    const open = withinBounds ? state.open : 0
    const active = withinBounds ? Math.min(state.active, open) : 0
    const running = open > 0 && state.activity !== 'idle'
    const pane = conversationPane(linked.link, linked.workspace.worktreeId)
    this.tracked.set(paneKey, { pane, running, open, active, since, unverifiableSince })
    const changed = prior
      ? running !== prior.running || open !== prior.open || active !== prior.active
      : reasons.has('watch') || open > 0
    if (changed) {
      this.deps.emit({ kind: 'workers', ...pane, running, open, active })
    }
  }

  // An unlinked conversation's workers no longer hold it.
  private forget(paneKey: string): void {
    const tracked = this.tracked.get(paneKey)
    this.tracked.delete(paneKey)
    if (tracked && (tracked.running || tracked.open > 0)) {
      this.deps.emit({ kind: 'workers', ...tracked.pane, running: false, open: 0, active: 0 })
    }
  }

  /** Recent chats' workers, each once: a restart may have outlived or missed their end. */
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
    this.poll?.cancel()
    this.poll = null
    this.tracked.clear()
    this.known.clear()
    for (const entry of this.pending.values()) {
      settle(entry)
    }
    this.pending.clear()
  }

  // Only conversations with open workers are polled; one without is read again at its next turn end.
  private schedule(): void {
    if (this.poll || this.openPanes().length === 0) {
      return
    }
    this.poll = this.deps.setTimer(() => {
      this.poll = null
      for (const paneKey of this.openPanes()) {
        void this.check(paneKey, 'poll')
      }
    }, CONVERSATION_WORKERS_POLL_MS)
  }

  private openPanes(): string[] {
    return [...this.tracked].flatMap(([paneKey, tracked]) => (tracked.open > 0 ? [paneKey] : []))
  }
}

function settle(entry: PendingCheck): void {
  for (const resolve of entry.settled) {
    resolve()
  }
}
