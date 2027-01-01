import {
  structuredAgentSessionChildOwesPermissionFollowUp,
  structuredAgentSessionPermissionRequiresAcquisition,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
// Accept sends separately, then derive each delivery step from journal/child state. Wait outside
// serialization for startup/readiness/provider calls so acceptance and Stop stay responsive.
// Recover earlier-process queued sends before any handover; running commands block input.

import { beginStructuredAgentSessionInputHandover } from './structured-agent-session-input-handover'
import {
  hasLiveBatchTurn,
  withLiveBatchTurn
} from '../providers/structured-agent-session-dispatch-input'
import { assertRestartKeptConversation } from './structured-agent-session-lost-conversation'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import {
  followRestartSelection,
  rejectUnreadyInput
} from './structured-agent-session-input-readiness'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionStartClaim } from '../startup/structured-agent-session-agent-start'
import type { StructuredAgentSessionProviderChildIdentity } from '../host/structured-agent-session-host-types'
import {
  recordStructuredAgentSessionDeliveryFailure,
  startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'
import type { StructuredAgentSessionPendingHandover } from './structured-agent-session-handover'
import { closeStructuredAgentSessionHandovers } from './structured-agent-session-handing-over'
import { structuredAgentSessionNextHandover } from './structured-agent-session-opening-send'
import { structuredAgentSessionCommandRunning } from '../operations/structured-agent-session-command-turn'
import type { StructuredAgentSessionStartReadiness } from '../startup/structured-agent-session-start-readiness'
import { holdRestartedStructuredAgentSessionSends } from '../termination/structured-agent-session-host-lifetime'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { waitsForCodexTurnOptions } from '../options/structured-agent-session-message-options'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { DeliveryProgress } from './structured-agent-session-delivery-progress'
import {
  selectableStructuredSubmission,
  selectedStructuredSubmission
} from './structured-agent-session-input-selection'

type Prepared =
  | 'retry-cli'
  | 'stop'
  | 'continue'
  | { start: StructuredAgentSessionStartClaim }
  | {
      ok: true
      awaited: StructuredAgentSessionProviderChildIdentity
      clientMessageId: string
      readiness: StructuredAgentSessionStartReadiness | null
      before: Promise<void>
    }

type StartFailure = NonNullable<Awaited<ReturnType<typeof startThatFailedWhileQueued>>>

export class StructuredAgentSessionDeliveryLoop {
  private readonly running = new Map<string, DeliveryProgress>()
  private readonly runs = new Map<string, Promise<void>>()
  private disposed = false

  constructor(private readonly deps: StructuredAgentSessionDeliveryLoopDeps) {}

  get isDisposed(): boolean {
    return this.disposed
  }

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId)
  }

  dispose(): void {
    this.disposed = true
    // The refusals this causes must read as a quit, not as a stop by the person.
    for (const { journal } of this.deps.sessions.values()) {
      closeStructuredAgentSessionHandovers(journal, 'hostRestarted')
    }
    const ids = [...this.running.keys()]
    this.running.clear()
    ids.forEach((id) => this.deps.activityChanged?.(id))
    this.deps.deliveryOrder.dispose()
  }

  /** Wake under serialization; re-read existing loops next step. Resolve when delivery parks; never reject. */
  wake(sessionId: string): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    this.deps.onWake?.(sessionId)
    this.running.get(sessionId)?.woke()
    if (this.running.has(sessionId)) {
      return this.runs.get(sessionId) ?? Promise.resolve()
    }
    const progress = new DeliveryProgress()
    this.running.set(sessionId, progress)
    this.deps.activityChanged?.(sessionId)
    const run = this.run(sessionId, progress).finally(() => {
      if (this.runs.get(sessionId) === run) {
        this.runs.delete(sessionId)
        if (this.running.get(sessionId) === progress) {
          this.stop(sessionId)
        }
      }
    })
    this.runs.set(sessionId, run)
    return run
  }

  private async run(sessionId: string, progress: DeliveryProgress): Promise<void> {
    // Only this run's current owner may act; a stopped or replaced run reads 'stop'.
    const owned = <T>(task: () => Promise<T>) =>
      this.deps.serialize(sessionId, async () =>
        this.running.get(sessionId) === progress ? task() : ('stop' as const)
      )
    const retryAfterIngress = async () => {
      await this.deps.waitForIngress(sessionId)
      // Even an ingress batch with no journal change releases the eviction veto.
      progress.woke()
    }
    try {
      for (;;) {
        progress.selectedMessageId = null
        const prepared = await this.deps.trackStart(owned(() => this.prepare(sessionId, progress)))
        if (prepared === 'stop') {
          return
        }
        if (prepared === 'retry-cli') {
          await retryAfterIngress()
          continue
        }
        if (prepared === 'continue') {
          continue
        }
        if ('start' in prepared) {
          // Outside the serialize: sends are accepted while the agent starts.
          const completed = await prepared.start.outcome.then(
            () => true,
            (error: unknown) => {
              this.deps.logger.warn('waiting for an agent start failed', {
                scope: 'delivery-loop-start',
                sessionId,
                error
              })
              return false
            }
          )
          if (!completed) {
            await owned(async () => this.stop(sessionId)).catch(() => {})
            return
          }
          continue
        }
        const { readiness, awaited, clientMessageId } = prepared
        if (readiness) {
          await readiness.wait()
        }
        await prepared.before
        const handed = await owned(() =>
          this.handOver(sessionId, awaited, clientMessageId, readiness !== null, progress)
        )
        if (handed === 'stop') {
          return
        }
        if (handed === 'retry-cli') {
          await retryAfterIngress()
          continue
        }
        if (handed !== 'continue') {
          await this.deps.trackStart(
            handed.run((resolve) => this.deps.serialize(sessionId, resolve))
          )
        }
      }
    } catch (error) {
      this.deps.logger.warn('delivering a queued message failed', {
        scope: 'delivery-loop',
        sessionId,
        error
      })
      const cause = { hostFault: true } as const
      await owned(async () => {
        try {
          const session = this.deps.sessions.get(sessionId)
          const selected =
            progress.selectedMessageId ??
            (session && (await selectedStructuredSubmission(session.journal))?.clientMessageId)
          await this.fail(sessionId, { startKey: null, cause }, selected ?? null)
        } finally {
          this.stop(sessionId)
        }
      }).catch((failure: unknown) => {
        // Keep failed-settlement leftovers for the next accept/open recovery.
        this.deps.logger.warn('recording a failed delivery failed', {
          scope: 'delivery-loop-fail',
          sessionId,
          error: failure
        })
      })
    }
  }

  private async prepare(sessionId: string, progress: DeliveryProgress): Promise<Prepared> {
    const session = this.deps.sessions.get(sessionId)
    await this.deps.deliveryOrder.reconcile(sessionId, session?.journal)
    // A step that proved no change since the last one would repeat forever; park until a commit or wake.
    if (!session || this.disposed || progress.decide(sessionId, this.deps).kind === 'park') {
      return this.stop(sessionId)
    }
    // Retry failed open recovery before delivery; never hand over earlier-process sends.
    await holdRestartedStructuredAgentSessionSends(
      this.deps.logger,
      sessionId,
      session.journal,
      this.deps.conversationFence(sessionId)
    )
    if (!(await this.deps.closeWhatTheUserClosed(sessionId))) {
      return this.stop(sessionId)
    }
    // Commands block while their child lives; ended command commits wake delivery again.
    const work = await this.deps.currentWork(sessionId)
    const oldest = await selectableStructuredSubmission(session.journal, work)
    if (!oldest || (session.child && work && structuredAgentSessionCommandRunning(work))) {
      return this.stop(sessionId)
    }
    progress.selectedMessageId = oldest.clientMessageId
    followRestartSelection(session, oldest)
    if (this.deps.startFlights?.get(sessionId)) {
      return { start: await progress.claim(sessionId, this.deps, oldest) }
    }
    const failedStart = await startThatFailedWhileQueued(session, oldest)
    if (failedStart) {
      return this.fail(sessionId, failedStart, oldest.clientMessageId)
    }
    const switched = await this.deps.switchForSubmission?.(sessionId, oldest)
    if (switched === 'stop' || switched === 'continue') {
      return switched === 'stop' ? this.stop(sessionId) : 'continue'
    }
    const liveBatch = hasLiveBatchTurn(session.journal, oldest.clientMessageId)
    const childBeforeRetire = session.child
    const retiringForPermission =
      !liveBatch &&
      childBeforeRetire !== null &&
      this.permissionReplacementRequired(sessionId, childBeforeRetire)
    const retired = liveBatch
      ? undefined
      : await this.deps.retireOutgrownChild(sessionId, undefined, oldest)
    if (retired === 'hold-cli') {
      return this.stop(sessionId)
    }
    if (retired === 'retry-cli') {
      return retired
    }
    if (retired === 'retired' && retiringForPermission) {
      progress.notePermissionRestart()
    }
    const child = this.deps.sessions.get(sessionId)?.child
    if (!child || child.close) {
      return { start: await progress.claim(sessionId, this.deps, oldest) }
    }
    if (!liveBatch && (await this.permissionReplacementHeldByWork(sessionId, session, child))) {
      return this.stop(sessionId)
    }
    return {
      ok: true,
      awaited: { generation: child.generation, fence: child.fence },
      clientMessageId: oldest.clientMessageId,
      readiness: child.phase === 'starting' ? this.deps.readiness(sessionId, child) : null,
      before: this.deps.deliveryOrder.beforeSend(sessionId, oldest.clientMessageId)
    }
  }

  private async handOver(
    sessionId: string,
    awaited: StructuredAgentSessionProviderChildIdentity,
    clientMessageId: string,
    waited: boolean,
    progress: DeliveryProgress
  ): Promise<'continue' | 'stop' | 'retry-cli' | StructuredAgentSessionPendingHandover> {
    const session = this.deps.sessions.get(sessionId)
    if (!session || this.disposed) {
      return this.stop(sessionId)
    }
    // Child identity may change during external readiness waits.
    const { child } = session
    const awaitedChild = child && sameProviderChild(child, awaited) ? child : null
    if (!awaitedChild) {
      const ended = session.lastEndedChild
      const endedFailure = ended ? structuredAgentSessionEndedChildFailure(ended) : undefined
      // User Stop/close is not start failure; re-derive after closed-send settlement.
      return endedFailure === null
        ? 'continue'
        : this.fail(
            sessionId,
            {
              startKey: awaited.generation,
              cause: endedFailure ?? { failure: agentSessionFailureFact('startFailed') }
            },
            clientMessageId
          )
    }
    // Stop may take the lane during readiness; recheck before steering into work it is ending.
    // An agent whose process already ended takes no send: its exit wakes a fresh start.
    if (
      (await this.deps.stopping(sessionId)) ||
      awaitedChild.phase !== 'ready' ||
      awaitedChild.exitObservation?.().rootExited ||
      (awaitedChild.generation !== null &&
        this.deps.adapter.endedBeforeAcquire?.(sessionId, awaitedChild.generation))
    ) {
      return this.stop(sessionId)
    }
    const work = await this.deps.currentWork(sessionId)
    const next = await structuredAgentSessionNextHandover(
      session,
      awaitedChild.fence,
      this.deps.readWork(sessionId),
      work,
      this.deps.adapter.takesSendNow?.(sessionId)
    )
    if (!next) {
      return this.stop(sessionId)
    }
    progress.selectedMessageId = next.clientMessageId
    followRestartSelection(session, next)
    const liveBatch = hasLiveBatchTurn(session.journal, next.clientMessageId)
    if (
      !liveBatch &&
      (waited ||
        next.clientMessageId !== clientMessageId ||
        (await this.deps.childOnOtherAccount?.(sessionId, next)))
    ) {
      const retiringForPermission = this.permissionReplacementRequired(sessionId, awaitedChild)
      const retired = await this.deps.retireOutgrownChild(sessionId, undefined, next)
      if (retired === 'hold-cli') {
        return this.stop(sessionId)
      }
      if (retired === 'retry-cli') {
        return retired
      }
      if (retired === 'retired' && retiringForPermission) {
        progress.notePermissionRestart()
      }
      if (session.child !== awaitedChild || awaitedChild.close) {
        return 'continue'
      }
    }
    if (
      await waitsForCodexTurnOptions(
        this.deps.record(sessionId),
        session.journal,
        next,
        awaitedChild,
        this.deps.adapter
      )
    ) {
      return this.stop(sessionId)
    }
    if (session.child !== awaitedChild || awaitedChild.close) {
      return 'continue'
    }
    if (
      !liveBatch &&
      (await this.permissionReplacementHeldByWork(sessionId, session, awaitedChild))
    ) {
      return this.stop(sessionId)
    }
    if (progress.consumePermissionRestart()) {
      try {
        await assertRestartKeptConversation('permission', next, sessionId, session, this.deps)
      } catch (error) {
        if (!(error instanceof StructuredAgentSessionInputNotAdmitted) || !error.outcome) {
          throw error
        }
        await rejectUnreadyInput(session, next, awaitedChild.fence, error.outcome, this.disposed)
        return 'continue'
      }
    }
    const handOver = (bound: typeof next) =>
      beginStructuredAgentSessionInputHandover(
        this.deps,
        sessionId,
        session,
        awaitedChild,
        bound,
        () => this.disposed
      )
    return (await withLiveBatchTurn(session.journal, next, handOver)) ?? 'continue'
  }

  private async fail(
    sessionId: string,
    failure: StartFailure,
    clientMessageId: string | null
  ): Promise<'continue'> {
    const session = this.deps.sessions.get(sessionId)
    if (session) {
      const ctx = await this.deps.failureTextContext(sessionId)
      await recordStructuredAgentSessionDeliveryFailure(
        session,
        this.deps.conversationFence(sessionId),
        failure,
        ctx,
        clientMessageId
      )
    }
    return 'continue'
  }

  private permissionReplacementRequired(
    sessionId: string,
    child: NonNullable<
      StructuredAgentSessionDeliveryLoopDeps['sessions'] extends ReadonlyMap<string, infer S>
        ? S
        : never
    >['child']
  ): boolean {
    if (!child || child.phase !== 'ready' || child.close) {
      return false
    }
    const mode = this.deps.immediatePermission?.(sessionId)
    if (!mode) {
      return false
    }
    return structuredAgentSessionPermissionRequiresAcquisition(
      this.deps.adapter,
      sessionId,
      child.permissionMode,
      mode
    )
  }

  private async permissionReplacementHeldByWork(
    sessionId: string,
    session: StructuredAgentSessionDeliveryLoopDeps['sessions'] extends ReadonlyMap<string, infer S>
      ? S
      : never,
    child: NonNullable<
      StructuredAgentSessionDeliveryLoopDeps['sessions'] extends ReadonlyMap<string, infer S>
        ? S
        : never
    >['child']
  ): Promise<boolean> {
    if (!this.permissionReplacementRequired(sessionId, child)) {
      return false
    }
    const settlesPermission =
      this.deps.adapter.settlesPermissionTransition?.(sessionId) ??
      this.deps.adapter.settlePermissionTransition !== undefined
    if (
      this.deps.childWorkOpen(sessionId) ||
      (!settlesPermission && this.deps.adapter.holdsDispatch?.(sessionId) === true)
    ) {
      return true
    }
    if (this.deps.adapter.permissionReplacementUnverifiable?.(sessionId) === true) {
      return false
    }
    return structuredAgentSessionChildOwesPermissionFollowUp(
      this.deps,
      sessionId,
      session.params.provider
    )
  }

  /** Clear under serialization so the next accept can wake a new loop. */
  private stop(sessionId: string): 'stop' {
    this.running.delete(sessionId)
    this.deps.activityChanged?.(sessionId)
    this.deps.deliveryOrder.parkSends(sessionId)
    this.deps.onParked?.(sessionId)
    return 'stop'
  }
}
