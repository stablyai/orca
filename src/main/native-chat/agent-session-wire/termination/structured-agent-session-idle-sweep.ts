// Derive owed work each tick, independent of viewers; retire quiet children and cached folds,
// preserving durable conversations for the next send.

import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionTaskQueue } from '../host/structured-agent-session-task-queue'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork as readHostWork } from '../observations/structured-agent-session-read-work'
import { unchangedStructuredAgentSessionChild } from './structured-agent-session-unchanged-child'
import {
  isRetryingCliUpgradeSweepClose,
  STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS,
  structuredAgentSessionChildHasOpenWork,
  sweepIdleChildBeforeWindow,
  type StructuredAgentSessionChildWorkReads,
  type StructuredAgentSessionIdleSweepDeps
} from './structured-agent-session-cli-upgrade-sweep'

export {
  STRUCTURED_AGENT_SESSION_CLI_UPGRADE_SWEEP_GRACE_MS,
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads,
  type StructuredAgentSessionIdleSweepDeps
}

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>
type HistoryCheck = {
  revalidate: (signal?: AbortSignal) => Promise<boolean>
  initialCheck: (read: () => Promise<boolean>) => Promise<boolean>
}

export const STRUCTURED_AGENT_SESSION_IDLE_SWEEP_INTERVAL_MS = 5 * 60_000
export const STRUCTURED_AGENT_SESSION_IDLE_MS = DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES * 60_000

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
    const confirmed = (await free()) && ((await deps.confirmIdle(id)) ?? 'idle') === 'idle'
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
    const check = (child: RunningChild | null) =>
      this.tickUnderSerialize(
        sessionId,
        release ? release() : child ? this.idleWindow() : agentIdleMs,
        child,
        !!release,
        onlyAccountKey
      )
    const unconfirmed = await this.deps.serialize(sessionId, () => check(null))
    if (!unconfirmed || this.deps.isDisposed()) {
      return
    }
    const answer = (await this.deps.confirmIdle(sessionId)) ?? 'idle'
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
    const retryingCliUpgradeClose = isRetryingCliUpgradeSweepClose(session.child, releasing)
    // Renew owed work every tick to allow a full window for the lead’s post-child wake-up.
    if (
      session.child &&
      session.child.phase !== 'starting' &&
      (this.deps.deliveryActive(sessionId) ||
        (!retryingCliUpgradeClose &&
          ((!releasing && this.deps.childWorkOpen(sessionId)) ||
            (await this.owesWork(sessionId, session)))))
    ) {
      this.deps.sessions.touch(sessionId)
      return null
    }
    // Never only keeps agents running; a handle with no agent still retires on the default window.
    const idleMs = agentIdleMs ?? (session.child ? null : STRUCTURED_AGENT_SESSION_IDLE_MS)
    const idleForMs =
      this.deps.now() - (this.deps.sessions.lastActivityAt(sessionId) ?? this.deps.now())
    if (idleMs === null || idleForMs < idleMs) {
      return await sweepIdleChildBeforeWindow({
        sessionId,
        child: session.child,
        confirmed,
        unchanged,
        idleForMs,
        releasing,
        retryingCliUpgradeClose,
        graceMs: this.deps.cliUpgradeSweepGraceMs,
        awaitsSchedule: this.deps.awaitsSchedule?.(sessionId, this.deps.now()) === true,
        check: this.deps.isCliBinaryOutdated,
        stillIdle: (guard) => this.stillIdle(sessionId, guard),
        stopAgent: this.deps.stopAgent
      })
    }
    if (session.child) {
      if (session.child.phase === 'starting') {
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
      await this.deps.stopAgent(
        sessionId,
        evictedBy,
        unchanged ? () => this.stillIdle(sessionId, unchanged) : undefined
      )
    }
    await this.deps.closeConversation(sessionId)
    return null
  }

  private stillIdle(sessionId: string, unchanged: () => boolean): boolean {
    return (
      unchanged() &&
      !this.deps.deliveryActive(sessionId) &&
      !structuredAgentSessionChildHasOpenWork(this.workReads(sessionId), null)
    )
  }

  private workReads(sessionId: string): Omit<StructuredAgentSessionChildWorkReads, 'currentWork'> {
    return {
      childWorkOpen: () => this.deps.childWorkOpen(sessionId),
      hasOpenDispatch: () => this.deps.hasOpenDispatch(sessionId),
      providerHoldsDispatch: () => this.deps.providerHoldsDispatch(sessionId)
    }
  }

  /** Without a child, leftover turns/prompts are history and cannot retain the handle. */
  private async owesWork(
    id: string,
    session: StructuredAgentSessionHostSession,
    signal?: AbortSignal,
    purpose?: 'history' | 'update'
  ): Promise<boolean> {
    const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
    if (signal?.aborted || submissions.some(isQueuedAgentJournalSubmission)) {
      return true
    }
    const work = await readHostWork(this.deps, id, { kind: 'child-work' }, signal)
    return purpose === 'history'
      ? work.activeTurn || work.actionablePrompt
      : (purpose === 'update' && work.working) ||
          structuredAgentSessionChildHasOpenWork(this.workReads(id), work)
  }
}
