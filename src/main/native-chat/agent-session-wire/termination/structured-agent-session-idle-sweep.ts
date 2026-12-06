// Derive owed work each tick, independent of viewers; retire quiet children and cached folds,
// preserving durable conversations for the next send.

import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionIdleConfirmation } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { JournalWorkAnswer } from '../../agent-session-journal/journal-work-read'
import {
  cutIdleStructuredAgentSessionChild,
  structuredAgentSessionIdleCutSnapshot,
  type StructuredAgentSessionIdleCutSnapshot
} from './structured-agent-session-idle-cut'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

export const STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS = 5 * 60_000
export const STRUCTURED_AGENT_SESSION_IDLE_MS = DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES * 60_000
/** A lapsable open Dispatch holds a quiet agent for this many idle windows. */
export const STRUCTURED_AGENT_SESSION_DISPATCH_HOLD_WINDOWS = 2

/** How an open Dispatch holds the agent: see `StructuredAgentSessionHostDeps.openDispatchHold`. */
export type StructuredAgentSessionOpenDispatchHold = 'none' | 'holds' | 'lapsable'

/** The host's configuration of its idle sweep. */
export type StructuredAgentSessionIdleSweepHostDeps = {
  idleSweep?: Pick<StructuredAgentSessionIdleSweepDeps, 'intervalMs' | 'idleMs'>
  /** The sweep's reading of open Dispatches: `lapsable` holds the agent only for the Dispatch hold
   *  window. Absent: `hasOpenDispatch`, which always holds. */
  openDispatchHold?: (
    record: Omit<AgentSessionRecord, 'lease'>
  ) => StructuredAgentSessionOpenDispatchHold
}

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
  /** Open Dispatch custody, re-read each tick. */
  openDispatchHold: (sessionId: string) => StructuredAgentSessionOpenDispatchHold
  /** Provider-retained, unanswered sends. */
  providerHoldsDispatch: (sessionId: string) => boolean
  admittedSendCount: (sessionId: string) => number
  /** Provider-declared background work, asked fresh before a running child's idle stop. */
  confirmIdle: (sessionId: string) => Promise<AgentSessionIdleConfirmation> | undefined
  store: StructuredAgentSessionCurrentWorkHost['store']
  /** Already inside nonreentrant session serialization; `onlyIf` is decided at the instant the
   *  child would be marked closing. */
  stopAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
  stopStartingAgent: (sessionId: string) => Promise<void>
  /** Whether the start's own deadline, which runs on awake time, still times this child. */
  startTimed: (sessionId: string, child: RunningChild) => boolean
  closeConversation: (sessionId: string) => Promise<boolean>
  logger: StructuredAgentSessionLogger
  intervalMs?: number
  /** Read every tick so a settings change applies without a restart; null never stops a chat. */
  idleMs?: () => number | null
  /** A client is subscribed to the chat; an early release leaves it to the window. */
  viewed?: (sessionId: string) => boolean
}

export type StructuredAgentSessionChildWorkReads = {
  /** Ended-generation turns/prompts cannot retain children; null means no held conversation. */
  currentWork: () => Promise<JournalWorkAnswer<'child-work'> | null>
  /** Provider evidence; bounded stores may have refused a record. */
  childWorkOpen: () => boolean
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
      const agentIdleMs = this.idleWindow()
      await Promise.allSettled(
        [...this.deps.sessions.keys()].map((sessionId) =>
          this.sweepSession(sessionId, agentIdleMs).catch((error: unknown) =>
            this.deps.logger.warn('an idle sweep step failed', {
              scope: 'idle-sweep',
              sessionId,
              error
            })
          )
        )
      )
    } finally {
      this.running = false
    }
  }

  /** Stop now what a sweep past the window would, for a finished run nobody watches; Never keeps
   *  it. `anyway` also stops a viewed or Never chat's idle agent, e.g. after an account switch. */
  async release(sessionId: string, anyway = false, onlyAccountKey?: string): Promise<void> {
    const window = (): 0 | null => (anyway ? 0 : this.releaseWindow(sessionId))
    if (!this.deps.isDisposed() && window() === 0) {
      await this.sweepSession(sessionId, 0, window, onlyAccountKey)
    }
  }

  private idleWindow(): number | null {
    return this.deps.idleMs ? this.deps.idleMs() : STRUCTURED_AGENT_SESSION_IDLE_MS
  }

  private releaseWindow(sessionId: string): 0 | null {
    return this.idleWindow() === null || this.deps.viewed?.(sessionId) ? null : 0
  }

  /** Ask outside serialization so a slow provider never delays user actions; recheck before stopping. */
  private async sweepSession(
    sessionId: string,
    agentIdleMs: number | null,
    release?: () => 0 | null,
    onlyAccountKey?: string
  ): Promise<void> {
    const unconfirmed = await this.deps.serialize(sessionId, () =>
      this.tickUnderSerialize(
        sessionId,
        release ? release() : agentIdleMs,
        null,
        !!release,
        onlyAccountKey
      )
    )
    if (!unconfirmed) {
      return
    }
    const answer = (await this.deps.confirmIdle(sessionId)) ?? 'idle'
    if (answer === 'unknown') {
      return
    }
    await this.deps.serialize(sessionId, async () => {
      if (answer === 'idle') {
        // The answer can take seconds; a window changed meanwhile (to Never, say) still applies.
        await this.tickUnderSerialize(
          sessionId,
          release ? release() : this.idleWindow(),
          unconfirmed,
          !!release,
          onlyAccountKey
        )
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
    // Facts from before the unserialized idle answer are stale; the cut compares against these,
    // taken before this section's first await.
    const snapshot =
      confirmed && session.child === confirmed && !releasing
        ? structuredAgentSessionIdleCutSnapshot(
            session,
            confirmed,
            this.deps.admittedSendCount(sessionId)
          )
        : null
    // Renew owed work every tick to allow a full window for the lead’s post-child wake-up. A
    // lapsable Dispatch holds without renewing, so a stuck one stops holding after its own window.
    const owed =
      session.child && session.child.phase !== 'starting'
        ? await this.owesWork(sessionId, session, releasing || agentIdleMs === null)
        : null
    if (owed === 'work') {
      this.deps.sessions.touch(sessionId)
      return null
    }
    const lapsable = owed === 'lapsable'
    // Never only keeps agents running; a handle with no agent still retires on the default window.
    const idleMs = agentIdleMs ?? (session.child ? null : STRUCTURED_AGENT_SESSION_IDLE_MS)
    if (idleMs === null || !this.quietFor(sessionId, idleMs, lapsable)) {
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
      if (session.child !== confirmed) {
        return session.child
      }
      if (snapshot && !snapshot.child.close) {
        if (!(await this.cut(sessionId, snapshot, lapsable))) {
          return null
        }
      } else {
        // A release, or a child already closing, takes main's stop, which rejoins the close.
        await this.deps.stopAgent(sessionId)
      }
    }
    await this.deps.closeConversation(sessionId)
    return null
  }

  /** Quiet past the selected policy's window: a lapsable Dispatch's hold, else the idle window. */
  private quietFor(sessionId: string, idleMs: number, lapsable: boolean): boolean {
    const windowMs = lapsable ? idleMs * STRUCTURED_AGENT_SESSION_DISPATCH_HOLD_WINDOWS : idleMs
    const lastActivityAt = this.deps.sessions.lastActivityAt(sessionId) ?? this.deps.now()
    return this.deps.now() - lastActivityAt >= windowMs
  }

  /** The guarded stop of a confirmed-idle child; true once it is gone. A refusal is a real change,
   *  so the quiet clock restarts; an unproven exit throws and the next tick rejoins its close. */
  private async cut(
    sessionId: string,
    snapshot: StructuredAgentSessionIdleCutSnapshot,
    lapsable: boolean
  ): Promise<boolean> {
    const outcome = await cutIdleStructuredAgentSessionChild(this.deps, sessionId, snapshot, () => {
      // The live setting decides: a switch to Never, or a longer window, during the answer keeps it.
      const idleMs = this.idleWindow()
      return idleMs !== null && this.quietFor(sessionId, idleMs, lapsable)
    })
    if (outcome === 'kept') {
      this.deps.sessions.touch(sessionId)
    }
    return outcome === 'stopped'
  }

  private async queuedOrDelivering(sessionId: string, session: StructuredAgentSessionHostSession) {
    return (
      this.deps.deliveryActive(sessionId) ||
      (await session.journal.reads.input({ kind: 'recoverable-submissions' })).submissions.some(
        isQueuedAgentJournalSubmission
      )
    )
  }

  /** Without a child, leftover turns/prompts are history and cannot retain the handle. `work` holds
   *  and renews; `lapsable` is an open Dispatch that holds only for its own window. A release, or
   *  Never, keeps main's reading: any open Dispatch is owed work. */
  private async owesWork(
    sessionId: string,
    session: StructuredAgentSessionHostSession,
    dispatchAlwaysHolds: boolean
  ): Promise<'work' | 'lapsable' | null> {
    if (
      (await this.queuedOrDelivering(sessionId, session)) ||
      structuredAgentSessionChildHasOpenWork(
        {
          childWorkOpen: () => this.deps.childWorkOpen(sessionId),
          providerHoldsDispatch: () => this.deps.providerHoldsDispatch(sessionId)
        },
        await readHostStructuredAgentSessionWork(this.deps, sessionId, { kind: 'child-work' })
      )
    ) {
      return 'work'
    }
    const dispatch = this.deps.openDispatchHold(sessionId)
    return dispatch === 'none'
      ? null
      : dispatch === 'lapsable' && !dispatchAlwaysHolds
        ? 'lapsable'
        : 'work'
  }
}
