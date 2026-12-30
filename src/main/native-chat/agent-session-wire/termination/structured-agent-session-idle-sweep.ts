// Derive owed work each tick, independent of viewers; retire quiet children and cached folds,
// preserving durable conversations for the next send.

import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { holdsOnlyAgentMail } from '../host/structured-agent-session-lease-release'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork as readHostWork } from '../observations/structured-agent-session-read-work'
import type { JournalWorkAnswer } from '../../agent-session-journal/current-work/journal-work-read'
import { unchangedStructuredAgentSessionChild } from './structured-agent-session-unchanged-child'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>
type IdleEviction = 'idle-sweep' | 'idle-release' | 'outside-history-refresh'
type HistoryCheck = {
  revalidate: (signal?: AbortSignal) => Promise<boolean>
  initialCheck: (read: () => Promise<boolean>) => Promise<boolean>
}

export const STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS = 5 * 60_000
export const STRUCTURED_AGENT_SESSION_IDLE_MS = DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES * 60_000

export type StructuredAgentSessionIdleSweepDeps = {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    lastActivityAt: (sessionId: string) => number | undefined
    touch: (sessionId: string) => void
  }
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  now: () => number
  isDisposed: () => boolean
  deliveryActive: (sessionId: string) => boolean
  /** Includes provider work not yet recorded. */
  childWorkOpen: (sessionId: string) => boolean
  hasOpenDispatch: (sessionId: string, pastDecidedRests?: boolean) => boolean
  /** Provider-retained, unanswered sends. */
  providerHoldsDispatch: (sessionId: string) => boolean
  /** Agent-declared work and jobs it left running, asked fresh before a running child's idle stop. */
  confirmIdle: (sessionId: string, agentOnly?: boolean) => Promise<AgentSessionIdleConfirmation>
  /** A provider schedule soon, or at `anyTime`, starts a turn, which stopping the child would lose. */
  awaitsSchedule?: (sessionId: string, now: number, anyTime?: boolean) => boolean
  /** Settle provider child work whose process exited or idle hold elapsed, before checking childWorkOpen. */
  reconcileStaleChildWork?: (sessionId: string) => boolean
  /** Bounded wait for provider writes already admitted; never rejects. */
  drainProviderEvidence: (sessionId: string) => Promise<unknown>
  store: StructuredAgentSessionCurrentWorkHost['store']
  /** Already inside nonreentrant session serialization; decide again at the point of close. */
  stopAgent: (sessionId: string, evictedBy: IdleEviction, onlyIf?: () => boolean) => Promise<void>
  stopStartingAgent: (sessionId: string) => Promise<void>
  /** Whether the start's own deadline, which runs on awake time, still times this child. */
  startTimed: (sessionId: string, child: RunningChild) => boolean
  closeConversation: (sessionId: string) => Promise<boolean>
  logger: StructuredAgentSessionLogger
  intervalMs?: number
  /** Read every tick so a settings change applies without a restart; null never stops a chat. */
  idleMs?: () => number | null
  /** One chat's own window, read every tick: milliseconds, null to never stop it, undefined to
   *  follow `idleMs`. A bot's chats name theirs through the bot's setting. */
  idleMsFor?: (sessionId: string) => number | null | undefined
  /** The chat owes something Orca keeps its agent for (a bot's open work item, say), so it is
   *  never stopped while this holds, whatever its window. */
  holdsOpenWork?: (sessionId: string) => Promise<boolean>
  /** A client is subscribed to the chat; an early release leaves it to the window. */
  viewed?: (sessionId: string) => boolean
  /** Optional periodic hook piggybacked on the sweep tick (e.g. daily quiet bot-chat close). */
  onTick?: (now: number) => Promise<void> | void
}

/** What the host takes from its owner to run the sweep. */
export type StructuredAgentSessionHostIdleSweepDeps = Pick<
  StructuredAgentSessionIdleSweepDeps,
  'intervalMs' | 'idleMs' | 'idleMsFor' | 'holdsOpenWork' | 'onTick'
>

export type StructuredAgentSessionChildWorkReads = {
  /** Ended-generation turns/prompts cannot retain children; null means no held conversation. */
  currentWork: () => Promise<JournalWorkAnswer<'child-work'> | null>
  /** Provider evidence; bounded stores may have refused a record. */
  childWorkOpen: () => boolean
  /** Open non-agent child work (background commands, monitors, workflows) that runs without model calls. */
  nonAgentChildWorkOpen?: (atLimit?: boolean) => boolean
  /** Orchestration dispatch custody; omitted when only live child-process work blocks eviction. */
  hasOpenDispatch?: () => boolean
  providerHoldsDispatch: () => boolean
}

/** Check turn, child, dispatch, held-send and prompt work without building a snapshot. */
export function structuredAgentSessionChildHasOpenWork(
  reads: Omit<StructuredAgentSessionChildWorkReads, 'currentWork'>,
  work: JournalWorkAnswer<'child-work'> | null
): boolean {
  return (
    work?.activeTurn === true ||
    reads.childWorkOpen() ||
    reads.hasOpenDispatch?.() === true ||
    reads.providerHoldsDispatch() ||
    work?.actionablePrompt === true
  )
}

export class StructuredAgentSessionIdleSweep {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false
  private readonly confirming = new Map<'sweep', Promise<void>>()

  constructor(private readonly deps: StructuredAgentSessionIdleSweepDeps) {}

  start(): void {
    this.timer = setInterval(
      () => void this.tick(),
      this.deps.intervalMs ?? STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS
    )
    this.timer.unref?.()
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Run sessions concurrently; skip overlapping ticks so one locked start cannot delay others. */
  async tick(): Promise<void> {
    if (this.running || this.deps.isDisposed()) {
      return
    }
    this.running = true
    try {
      await Promise.allSettled(
        [...this.deps.sessions.keys()].map((sessionId) =>
          this.sweepSession(sessionId, this.idleWindow(sessionId)).catch((error: unknown) =>
            this.deps.logger.warn('an idle sweep step failed', {
              scope: 'idle-sweep',
              sessionId,
              error
            })
          )
        )
      )
      if (!this.deps.isDisposed() && this.deps.onTick) {
        try {
          await this.deps.onTick(this.deps.now())
        } catch (error: unknown) {
          this.deps.logger.warn('an idle sweep hook failed', {
            scope: 'idle-sweep',
            error
          })
        }
      }
    } finally {
      this.running = false
    }
  }

  /** Stop now what a sweep past the window would, for a finished run nobody watches, even with a
   *  schedule pending; Never keeps it. `anyway` also stops a viewed or Never chat's idle agent,
   *  e.g. after an account switch. */
  async release(sessionId: string, anyway = false, onlyAccountKey?: string): Promise<void> {
    const window = (): 0 | null => (anyway ? 0 : this.releaseWindow(sessionId))
    if (!this.deps.isDisposed() && window() === 0) {
      await this.sweepSession(sessionId, 0, window, onlyAccountKey)
    }
  }

  /** Updates only inspect the child. History refresh may retire it after revalidation. */
  retireIdleChild = async (
    tasks: StructuredAgentSessionTaskQueue,
    id: string,
    current: () => boolean,
    action: HistoryCheck | ((idle: () => boolean) => void)
  ): Promise<boolean> => {
    const { deps } = this
    const history = typeof action === 'object' ? action : null
    const session = deps.sessions.get(id)
    const idle = () =>
      !deps.isDisposed() &&
      current() &&
      !deps.deliveryActive(id) &&
      !structuredAgentSessionChildHasOpenWork(this.workReads(id), null)
    if (!session?.child) {
      return false
    }
    const journalFree = async (signal?: AbortSignal) =>
      !(await this.owesWork(id, session, signal, history ? 'history' : 'update')) &&
      !signal?.aborted &&
      !(await session.journal.reads.pendingSubmissions()).length
    const free = async (signal?: AbortSignal) =>
      !signal?.aborted &&
      idle() &&
      (signal || !history ? await journalFree(signal) : await history.initialCheck(journalFree)) &&
      idle()
    // An update's restart ends the whole tree, as any shutdown does, so left jobs don't hold it.
    const confirmed = (await free()) && (await deps.confirmIdle(id, !history)) === 'idle'
    if (!confirmed || !idle() || (history && !(await history.revalidate()))) {
      return false
    }
    return tasks.retireIfIdle(
      id,
      async (signal) =>
        idle() &&
        (await deps.drainProviderEvidence(id)) === 'drained' &&
        (await free(signal)) &&
        !signal.aborted &&
        (!history || (await history.revalidate(signal))),
      async (currentTask) => {
        if (typeof action === 'function') {
          action(idle)
          return true
        }
        await deps.stopAgent(id, 'outside-history-refresh', () => currentTask() && idle())
        return deps.sessions.get(id) === session && !session.child && !deps.isDisposed()
      }
    )
  }

  /** The chat's own window when it names one, else the global one. */
  private idleWindow(sessionId: string): number | null {
    const own = this.deps.idleMsFor?.(sessionId)
    if (own !== undefined) {
      return own
    }
    return this.deps.idleMs ? this.deps.idleMs() : STRUCTURED_AGENT_SESSION_IDLE_MS
  }

  private releaseWindow(sessionId: string): 0 | null {
    return this.idleWindow(sessionId) === null || this.deps.viewed?.(sessionId) ? null : 0
  }

  /** Ask outside serialization so a slow provider never delays user actions; recheck before stopping. */
  private async sweepSession(
    sessionId: string,
    agentIdleMs: number | null,
    release?: () => 0 | null,
    onlyAccountKey?: string
  ): Promise<void> {
    const check = (child: RunningChild | null) =>
      this.tickUnderSerialize(
        sessionId,
        release ? release() : child ? this.idleWindow(sessionId) : agentIdleMs,
        child,
        !!release,
        onlyAccountKey
      )
    const unconfirmed = await this.deps.serialize(sessionId, () => check(null))
    if (!unconfirmed || this.deps.isDisposed()) {
      return
    }
    const confirm = () => this.deps.confirmIdle(sessionId)
    // Each answer can start a process, so chats that fall due together are asked one at a time.
    const answer = await (release
      ? confirm()
      : runKeyedSerializedOperation(this.confirming, 'sweep', async () =>
          !this.deps.isDisposed() && this.deps.sessions.get(sessionId)?.child === unconfirmed
            ? confirm()
            : 'unknown'
        ))
    if (answer === 'unknown' || this.deps.isDisposed()) {
      return
    }
    await this.deps.serialize(sessionId, async () => {
      if (answer === 'idle') {
        // The answer can take seconds; a window changed meanwhile (to Never, say) still applies.
        await check(unconfirmed)
      } else if (this.deps.sessions.get(sessionId)?.child === unconfirmed) {
        this.deps.sessions.touch(sessionId)
      }
    })
  }

  /** Recheck under serialization to include queued acceptance; a running child must be confirmed idle. */
  private async tickUnderSerialize(
    sessionId: string,
    agentIdleMs: number | null,
    confirmed: RunningChild | null,
    releasing = false,
    onlyAccountKey?: string
  ): Promise<RunningChild | null> {
    const session = this.deps.sessions.get(sessionId)
    if (!session || this.deps.isDisposed()) {
      return null
    }
    if (onlyAccountKey !== undefined && session.child?.accountKey !== onlyAccountKey) {
      return null
    }
    // Wall-clock idle counts sleep, so it never ends a start its own deadline still times.
    if (session.child?.phase === 'starting' && this.deps.startTimed(sessionId, session.child)) {
      return null
    }
    // Land provider writes still committing so the work read and snapshot below include them.
    let unchanged: (() => boolean) | undefined
    if (confirmed && session.child === confirmed && !confirmed.close) {
      await this.deps.drainProviderEvidence(sessionId)
      unchanged = unchangedStructuredAgentSessionChild(session, confirmed)
    }
    // Reconcile expired provider holds even under Never or when child-work tracking has no handle.
    if (
      session.child &&
      session.child.phase !== 'starting' &&
      this.deps.reconcileStaleChildWork?.(sessionId)
    ) {
      await this.deps.drainProviderEvidence(sessionId)
      // Work settled here was owed until now, so its wake-up gets the full window too.
      this.deps.sessions.touch(sessionId)
      return null
    }
    const pastDecidedRests = !releasing && (await this.mayStopPastDecidedRests(sessionId, session))
    // Renew owed work every tick to allow a full window for the lead’s post-child wake-up.
    if (
      session.child &&
      session.child.phase !== 'starting' &&
      ((!releasing && this.deps.childWorkOpen(sessionId)) ||
        this.deps.deliveryActive(sessionId) ||
        (await this.owesWork(
          sessionId,
          session,
          undefined,
          pastDecidedRests ? 'idle-window' : undefined
        )))
    ) {
      this.deps.sessions.touch(sessionId)
      return null
    }
    // Never only keeps agents running; a handle with no agent still retires on the default window.
    const idleMs = agentIdleMs ?? (session.child ? null : STRUCTURED_AGENT_SESSION_IDLE_MS)
    if (idleMs === null) {
      return null
    }
    const lastActivityAt = this.deps.sessions.lastActivityAt(sessionId) ?? this.deps.now()
    if (this.deps.now() - lastActivityAt < idleMs) {
      return null
    }
    if (session.child) {
      if (session.child.phase === 'starting') {
        // A start after the run ended is someone's new send.
        if (releasing) {
          return null
        }
        await this.deps.stopStartingAgent(sessionId)
        return null
      }
      if (!releasing && this.deps.awaitsSchedule?.(sessionId, this.deps.now())) {
        return null
      }
      if (session.child !== confirmed) {
        return session.child
      }
      const evictedBy = releasing ? 'idle-release' : 'idle-sweep'
      const stillIdle = () =>
        unchanged?.() === true &&
        !this.deps.deliveryActive(sessionId) &&
        !structuredAgentSessionChildHasOpenWork(this.workReads(sessionId, pastDecidedRests), null)
      await this.deps.stopAgent(sessionId, evictedBy, unchanged ? stillIdle : undefined)
    }
    await this.deps.closeConversation(sessionId)
    return null
  }

  /** A failed turn's stop would read as a crash, so its worker keeps its agent.
   *  So does one with a schedule, which would die with the agent. */
  private async mayStopPastDecidedRests(
    sessionId: string,
    session: StructuredAgentSessionHostSession
  ): Promise<boolean> {
    return (
      session.child !== null &&
      this.deps.hasOpenDispatch(sessionId) &&
      !this.deps.awaitsSchedule?.(sessionId, this.deps.now(), true) &&
      (await holdsOnlyAgentMail(session.journal, (reason) => reason === 'failed'))
    )
  }

  private workReads(
    sessionId: string,
    pastDecidedRests = false
  ): Omit<StructuredAgentSessionChildWorkReads, 'currentWork'> {
    return {
      childWorkOpen: () => this.deps.childWorkOpen(sessionId),
      hasOpenDispatch: () => this.deps.hasOpenDispatch(sessionId, pastDecidedRests),
      providerHoldsDispatch: () => this.deps.providerHoldsDispatch(sessionId)
    }
  }

  /** Without a child, leftover turns/prompts are history and cannot retain the handle. */
  private async owesWork(
    id: string,
    session: StructuredAgentSessionHostSession,
    signal?: AbortSignal,
    purpose?: 'history' | 'update' | 'idle-window'
  ): Promise<boolean> {
    const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
    if (signal?.aborted || submissions.some(isQueuedAgentJournalSubmission)) {
      return true
    }
    if (purpose !== 'history' && purpose !== 'update' && (await this.deps.holdsOpenWork?.(id))) {
      return true
    }
    const work = await readHostWork(this.deps, id, { kind: 'child-work' }, signal)
    return purpose === 'history'
      ? work.activeTurn || work.actionablePrompt
      : (purpose === 'update' && work.working) ||
          structuredAgentSessionChildHasOpenWork(
            this.workReads(id, purpose === 'idle-window'),
            work
          )
  }
}
