// Whether a chat conversation's orchestration workers still run, so its connector shows it working
// after the turn that started them ends.
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, type ConversationPane } from './external-conversation-types'
import {
  CLEAR_WORKERS,
  NONE_WORKERS,
  type ConversationWorkerAnswer,
  type ConversationWorkerReadOptions,
  type WorkerRead,
  type WorkersSnapshot
} from './external-conversation-worker-activities'

export {
  conversationWorkerActivities,
  type ConversationWorkersHost,
  type WorkersSnapshot
} from './external-conversation-worker-activities'

// While some run, how often their end is looked for.
const CONVERSATION_WORKERS_POLL_MS = 10_000
// A worker that never settles cannot keep a conversation working past this after the bot's last turn.
const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
// Lost contact is no exit, but a host that never answers again cannot hold the conversation either.
const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

type Tracked = {
  pane: ConversationPane
  running: boolean
  // An idle worker is read on: it resumes without a turn of this conversation's.
  open: number
  active: number
  tasks: number
  // Separate 6-hour bounds for workers and background tasks so one never shortens the other.
  since: number
  tasksSince: number
  unverifiableSince: number | null
  // The last worker read failed; keep retrying on the poll until one succeeds.
  workersUnverified: boolean
}

export type ConversationWorkersDeps = Pick<ConversationEventsDeps, 'setTimer' | 'now'> & {
  /** What the workers each of these chat conversations started are doing, by session id, in one
   *  read; null where none can be read. */
  workerActivities: (
    links: readonly ExternalConversationLink[],
    options?: ConversationWorkerReadOptions
  ) => Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null>
  linkedFor: (paneKey: string) => LinkedConversation | null
  emit: (event: ConversationEvent) => void
}

/**
 * Why a chat's workers are read: its turn ended (which restarts the running bound), a watch began
 * (whose first read is told even when none runs, since an earlier process may have told otherwise),
 * a poll while some run, or a tasks-only refresh on an idle status update.
 */
type ConversationWorkersRead = 'turn-ended' | 'watch' | 'poll' | 'tasks'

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
  // Panes whose worker check moved out of `pending` into an awaited read for this generation.
  private inFlight = new Set<string>()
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
  snapshotOf(paneKey: string): WorkersSnapshot {
    const tracked = this.tracked.get(paneKey)
    return tracked === undefined
      ? {}
      : {
          workersRunning: tracked.running,
          workers: { open: tracked.open, active: tracked.active, tasks: tracked.tasks }
        }
  }

  /** Whether the last read saw live Claude background tasks on this pane. */
  hasTasks(paneKey: string): boolean {
    return (this.tracked.get(paneKey)?.tasks ?? 0) > 0
  }

  /** Read-only: whether this pane has a pending/in-flight worker read or tracked open/running/unverified workers or tasks. */
  hasPendingActivity(paneKey: string): boolean {
    if (this.pending.has(paneKey) || this.inFlight.has(paneKey)) {
      return true
    }
    const tracked = this.tracked.get(paneKey)
    return Boolean(
      tracked &&
      (tracked.running || tracked.open > 0 || tracked.tasks > 0 || tracked.workersUnverified)
    )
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
      const flight = this.inFlight
      for (const paneKey of batch.keys()) {
        flight.add(paneKey)
      }
      try {
        await this.read(batch)
      } catch (error) {
        // One failed apply must not wedge every later check behind it.
        console.warn('[connector] could not apply conversations’ workers', error)
        for (const entry of batch.values()) {
          settle(entry)
        }
        this.schedule()
      } finally {
        for (const paneKey of batch.keys()) {
          flight.delete(paneKey)
        }
      }
    }
    this.reading = false
  }

  private async read(batch: Map<string, PendingCheck>): Promise<void> {
    const { generation } = this
    const linked = new Map<string, LinkedConversation>()
    const readWorkers = new Set<string>()
    for (const [paneKey, entry] of batch) {
      const conversation = this.deps.linkedFor(paneKey)
      if (conversation) {
        linked.set(paneKey, conversation)
        const prior = this.tracked.get(paneKey)
        const needsWorkers =
          entry.reasons.has('watch') ||
          entry.reasons.has('turn-ended') ||
          !prior ||
          (entry.reasons.has('poll') && (prior.open > 0 || prior.workersUnverified))
        if (needsWorkers) {
          readWorkers.add(conversation.link.sessionId)
        }
      } else {
        this.forget(paneKey)
      }
    }
    let activities: ReadonlyMap<string, ConversationWorkerAnswer> | null | undefined
    try {
      activities =
        linked.size > 0
          ? await this.deps.workerActivities(
              [...linked.values()].map(({ link }) => link),
              { readWorkers }
            )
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
        if (answer !== null && typeof answer === 'object' && 'tasksOnly' in answer) {
          this.applyTasksOnly(paneKey, conversation, answer.tasks)
        } else {
          const unread = answer === 'unread' || (answer !== null && 'unread' in answer)
          const activity = unread
            ? this.unreadActivity(paneKey, answer === 'unread' ? undefined : answer.tasks)
            : answer
          if (activity !== null) {
            this.apply(paneKey, conversation, activity, entry.reasons, unread)
          }
        }
        settle(entry)
      }
    }
    this.schedule()
  }

  // An unread worker read keeps open workers under the out-of-contact bound, with any fresh task count.
  private unreadActivity(paneKey: string, freshTasks?: number): WorkerRead {
    const k = this.tracked.get(paneKey)
    const tasks = freshTasks ?? k?.tasks ?? 0
    if (!k || k.open === 0) {
      return tasks > 0 ? { activity: 'none', open: 0, active: 0, tasks } : NONE_WORKERS
    }
    return { activity: k.running ? 'unverifiable' : 'idle', open: k.open, active: 0, tasks }
  }

  private apply(
    paneKey: string,
    linked: LinkedConversation,
    read: WorkerRead,
    reasons: ReadonlySet<ConversationWorkersRead>,
    workersUnverified: boolean
  ): void {
    const now = this.deps.now()
    const prior = this.tracked.get(paneKey)
    const since = !prior || prior.open === 0 ? now : prior.since
    const { tasks, tasksSince } = boundedTasks(read.tasks, prior, now)
    const unverifiableSince =
      read.activity === 'unverifiable' ? (prior?.unverifiableSince ?? now) : null
    const workersWithinCap = read.open > 0 && now - since < CONVERSATION_WORKERS_MAX_RUNNING_MS
    const unverifiableExpired =
      unverifiableSince !== null &&
      now - unverifiableSince >= CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    // Past 15 min unverifiable, drop `running` without dropping `open` to 0 so an unreachable
    // paired host does not latch a live status line closed before the 6-hour cap.
    const open = workersWithinCap ? read.open : 0
    const active = workersWithinCap && !unverifiableExpired ? Math.min(read.active, open) : 0
    const counts = { open, active, tasks }
    const running = open > 0 && !unverifiableExpired && read.activity !== 'idle'
    const pane = conversationPane(linked.link, linked.workspace.worktreeId)
    this.tracked.set(paneKey, {
      pane,
      running,
      ...counts,
      since,
      tasksSince,
      unverifiableSince,
      workersUnverified
    })
    const changed = prior
      ? running !== prior.running ||
        open !== prior.open ||
        active !== prior.active ||
        tasks !== prior.tasks
      : reasons.has('watch') || open > 0 || tasks > 0
    if (changed) {
      this.deps.emit({ kind: 'workers', ...pane, running, ...counts })
    }
  }

  private applyTasksOnly(paneKey: string, linked: LinkedConversation, rawTasks: number): void {
    const prior = this.tracked.get(paneKey)
    if (!prior) {
      return
    }
    const { tasks, tasksSince } = boundedTasks(rawTasks, prior, this.deps.now())
    const pane = conversationPane(linked.link, linked.workspace.worktreeId)
    this.tracked.set(paneKey, { ...prior, pane, tasks, tasksSince })
    if (tasks !== prior.tasks) {
      this.deps.emit({
        kind: 'workers',
        ...pane,
        running: prior.running,
        open: prior.open,
        active: prior.active,
        tasks
      })
    }
  }

  // An unlinked conversation's workers no longer hold it.
  private forget(paneKey: string): void {
    const tracked = this.tracked.get(paneKey)
    this.tracked.delete(paneKey)
    if (tracked && (tracked.running || tracked.open > 0 || tracked.tasks > 0)) {
      this.deps.emit({ kind: 'workers', ...tracked.pane, ...CLEAR_WORKERS })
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
    this.inFlight = new Set()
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
    return [...this.tracked].flatMap(([k, t]) =>
      t.open > 0 || t.tasks > 0 || t.workersUnverified ? [k] : []
    )
  }
}

function boundedTasks(
  rawTasks: number,
  prior: Pick<Tracked, 'tasks' | 'tasksSince'> | undefined,
  now: number
): { tasks: number; tasksSince: number } {
  const tasksSince = !prior || prior.tasks === 0 ? now : prior.tasksSince
  const tasksWithinCap = rawTasks > 0 && now - tasksSince < CONVERSATION_WORKERS_MAX_RUNNING_MS
  return {
    tasks: tasksWithinCap ? Math.min(Math.max(0, rawTasks), 1_000) : 0,
    tasksSince
  }
}

function settle(entry: PendingCheck): void {
  for (const resolve of entry.settled) {
    resolve()
  }
}
