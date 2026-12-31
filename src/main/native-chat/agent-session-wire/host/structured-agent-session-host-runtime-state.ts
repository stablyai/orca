import {
  sameProviderChild,
  heldProviderChildReader
} from './structured-agent-session-provider-child'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { createRestartReconciler } from '../recovery/structured-agent-session-restart-reconcile'
import { StructuredAgentSessionDeliveryOrder } from '../delivery/structured-agent-session-delivery-order'
import type { AgentSessionOwnerProbe } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  createDeferredStructuredAgentSessionEventSink,
  type DeferredStructuredAgentSessionEventSink,
  type StructuredAgentSessionSinkBarrier
} from '../journal-ingress/structured-agent-session-event-sink'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionHostDeps
} from './structured-agent-session-host-types'
import { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import { StructuredAgentSessionStartFlights } from '../startup/structured-agent-session-start-flight'
import { StructuredAgentSessionLeaseRenewer } from './structured-agent-session-lease-renewer'
import { resolveStructuredSessionRecovery } from '../recovery/structured-agent-session-recovery-resolution'
import { recordAgentSessionStartup } from '../../../observability/agent-session-instrumentation'
import { StructuredAgentSessionStartupAttempts } from '../startup/structured-agent-session-startup-deadlines'

import type { StructuredAgentSessionExpiredStartup } from '../startup/structured-agent-session-startup-tracking'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import {
  StructuredAgentSessionStartupContractError,
  StructuredAgentSessionStartupExpiredError
} from '../startup/structured-agent-session-startup-attempt-contract'

export class StructuredAgentSessionHostRuntimeState {
  private readonly eventSinks = new Map<string, DeferredStructuredAgentSessionEventSink>()
  private readonly directActive = new Set<string>()
  readonly deliveryOrder = new StructuredAgentSessionDeliveryOrder()
  readonly acquireAborts: StructuredAgentSessionAcquireAborts
  readonly startFlights: StructuredAgentSessionStartFlights
  readonly reconcileLeases: ReturnType<typeof createRestartReconciler>
  readonly startupAttempts: StructuredAgentSessionStartupAttempts
  private readonly leaseRenewer: StructuredAgentSessionLeaseRenewer

  constructor(
    private readonly deps: StructuredAgentSessionHostDeps,
    /** Held children renew without PID probes. */
    private readonly sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
    private readonly onEventSinkFailure?: (sessionId: string, error: unknown) => void,
    /** Expire published starts; still-acquiring attempts abort here. */
    onStartupExpired?: (expired: StructuredAgentSessionExpiredStartup) => void,
    private readonly deliveryActive?: (sessionId: string) => boolean,
    private readonly childWork?: Pick<
      StructuredAgentSessionClientDelivery,
      'childWorkOpen' | 'drainChildWork'
    >,
    onStartSettled?: (sessionId: string) => void
  ) {
    const onFlightChanged = (id: string): void => {
      this.refreshActivity(id)
      if (!this.acquireAborts.has(id) && !this.startFlights.has(id)) {
        onStartSettled?.(id)
      }
    }
    this.acquireAborts = new StructuredAgentSessionAcquireAborts(onFlightChanged)
    this.startFlights = new StructuredAgentSessionStartFlights(onFlightChanged)
    this.startupAttempts = new StructuredAgentSessionStartupAttempts({
      ...(deps.startupLimits ? { limits: deps.startupLimits } : {}),
      settled: recordAgentSessionStartup,
      expire: (expired) => {
        this.acquireAborts.abort(expired.sessionId, new StructuredAgentSessionStartupExpiredError())
        if (expired.child !== null) {
          onStartupExpired?.(expired)
        }
      },
      // The exited child still ends through its own exit; only the start's waits are cancelled.
      breach: ({ sessionId, attemptId, agent }) => {
        deps.logger.warn('an agent adapter gave no startup outcome after its process exited', {
          scope: 'startup-contract',
          sessionId,
          attemptId,
          agent
        })
        this.acquireAborts.abort(sessionId, new StructuredAgentSessionStartupContractError(agent))
      }
    })
    const leaseBase = {
      store: deps.store,
      probe: (record: AgentSessionRecord) => this.probeRecord(record),
      ...(deps.probeOwners ? { probeMany: deps.probeOwners } : {}),
      now: () => this.deps.now?.() ?? Date.now()
    }
    this.leaseRenewer = new StructuredAgentSessionLeaseRenewer({
      ...leaseBase,
      holdsLiveChild: heldProviderChildReader(sessions, deps.adapter),
      hasExitedChild: (id, fence) => {
        const child = sessions.get(id)?.child
        return child?.fence === fence && child.exitObservation?.().rootExited === true
      },
      // Ownership errors remain transient/visible; only sink I/O failure may force provider shutdown.
      logger: deps.logger
    })
    this.reconcileLeases = createRestartReconciler(leaseBase)
  }

  private executing(sessionId: string): boolean {
    return this.hasDeliveryWork(sessionId, 'execution')
  }

  hasDeliveryWork(sessionId: string, scope?: 'execution'): boolean {
    const delivery = this.startFlights.has(sessionId) || this.deliveryActive?.(sessionId) === true
    if (!scope || delivery) {
      return delivery
    }
    const session = this.sessions.get(sessionId)
    const child = session?.child
    return (
      this.acquireAborts.has(sessionId) ||
      this.hasPendingIngress(sessionId) ||
      (!!child &&
        (child.phase === 'starting' ||
          !!child.close ||
          (!!session?.lastEndedChild && sameProviderChild(session.lastEndedChild, child))))
    )
  }

  /** Open main-agent turn or prompt as last read, excluding background child work. */
  hasDirectActivity(sessionId: string): boolean {
    return this.directActive.has(sessionId)
  }

  /** Current owners cover ingress synchronously; the named reader covers gaps between turn writes. */
  refreshActivity(sessionId: string): void {
    const database = this.deps.journalDatabase
    if (this.executing(sessionId)) {
      this.setActive(sessionId, true)
      return
    }
    const session = this.sessions.get(sessionId)
    const child = session?.child
    if (!session || !child || database.isClosed) {
      this.setActive(sessionId, false)
      return
    }
    if (session.activityRead) {
      return
    }
    const release = database.holdActivity()
    database.setSessionActive(sessionId, false)
    session.activityRead = Promise.resolve()
      .then(() => this.readActivity(sessionId, session))
      .finally(release)
  }

  private setActive(sessionId: string, active: boolean, direct = active): void {
    if (direct) {
      this.directActive.add(sessionId)
    } else {
      this.directActive.delete(sessionId)
    }
    this.deps.journalDatabase.setSessionActive(sessionId, active)
    // Quit ends every agent, but its unfinished chats may continue after the restart.
    if (!active && !this.acquireAborts.quitting) {
      this.deps.onSessionAtRest?.(sessionId)
    }
  }

  private async readActivity(
    sessionId: string,
    session: StructuredAgentSessionHostSession
  ): Promise<void> {
    const database = this.deps.journalDatabase
    try {
      while (this.sessions.get(sessionId) === session) {
        const child = session.child
        if (this.executing(sessionId) || !child || database.isClosed) {
          this.setActive(sessionId, this.executing(sessionId))
          return
        }
        const cursor = session.journal.cursor()
        const physical = session.journal.physicalCursor()
        const revision = session.operationalRevision
        const current = () =>
          this.sessions.get(sessionId) === session &&
          session.child === child &&
          sameJournalCursor(cursor, session.journal.cursor()) &&
          sameJournalCursor(physical, session.journal.physicalCursor()) &&
          revision === session.operationalRevision
        try {
          const work = await readHostStructuredAgentSessionWork(
            { store: this.deps.store, sessions: this.sessions },
            sessionId,
            { kind: 'child-work' }
          )
          if (!current()) {
            continue
          }
          const direct = this.executing(sessionId) || work.activeTurn || work.actionablePrompt
          this.setActive(
            sessionId,
            direct || this.childWork?.childWorkOpen(sessionId) === true,
            direct
          )
        } catch (error) {
          if (!current()) {
            continue
          }
          const active = this.executing(sessionId)
          // An unread prompt may be open, so open child work except commands still counts as direct.
          this.setActive(
            sessionId,
            active,
            active || this.childWork?.childWorkOpen(sessionId, 'non-command') === true
          )
          if (!database.isClosed && !session.journal.isClosed) {
            this.deps.logger.warn('reading live chat activity failed', {
              scope: 'journal-database-activity',
              sessionId,
              error
            })
          }
        }
        return
      }
      this.refreshActivity(sessionId)
    } finally {
      session.activityRead = undefined
    }
  }

  startLeaseRenewal = (): void => this.leaseRenewer.start()

  hasPendingIngress(sessionId: string): boolean {
    return (this.eventSinks.get(sessionId)?.state().queuedWorkOperations ?? 0) > 0
  }

  stopLeaseRenewal = (): Promise<void> => this.leaseRenewer.stop()

  eventSinkFor(sessionId: string): DeferredStructuredAgentSessionEventSink {
    const sink = this.currentEventSink(sessionId) ?? this.mintEventSink(sessionId)
    this.eventSinks.set(sessionId, sink)
    return sink
  }

  sealEventSink = (sessionId: string): void => this.eventSinks.get(sessionId)?.seal()

  /** Failed sinks retain permanent barrier errors; discard instead of reusing them. */
  currentEventSink(sessionId: string): DeferredStructuredAgentSessionEventSink | undefined {
    const existing = this.eventSinks.get(sessionId)
    if (existing?.state().failed) {
      existing.close()
      this.eventSinks.delete(sessionId)
      return undefined
    }
    return existing
  }

  /** Cache only after adoption so failed attempts cannot leave queues for later attaches. */
  mintEventSink(sessionId: string): DeferredStructuredAgentSessionEventSink {
    const minted: DeferredStructuredAgentSessionEventSink =
      createDeferredStructuredAgentSessionEventSink({
        sessionId,
        logger: this.deps.logger,
        onWorkChanged: () => this.refreshActivity(sessionId),
        onFailed: (error) => {
          // Attempt sinks cannot force down the session’s adopted provider.
          if (this.eventSinks.get(sessionId) === minted) {
            this.onEventSinkFailure?.(sessionId, error)
          }
        }
      })
    return minted
  }

  adoptEventSink(sessionId: string, sink: DeferredStructuredAgentSessionEventSink): void {
    const replaced = this.eventSinks.get(sessionId)
    if (replaced && replaced !== sink) {
      replaced.close()
    }
    this.eventSinks.set(sessionId, sink)
    this.refreshActivity(sessionId)
  }

  discardEventSink(sessionId: string): void {
    this.eventSinks.delete(sessionId)
    this.refreshActivity(sessionId)
  }

  /** `landed` waits only for admitted writes, and is false while streamed text is still unsaved. */
  async flushEventSink(sessionId: string, landed?: true): Promise<boolean> {
    const sink = () => this.currentEventSink(sessionId)
    const ok = Promise.resolve({ ok: true } as const)
    // A forced save asks in the same task as its flush, so text a source saves only on ask is saved.
    void (landed || sink()?.hasLiveText())
    await this.requireSuccessfulBarrier((landed ? sink()?.landed() : sink()?.drained()) ?? ok)
    if (!landed) {
      await this.childWork?.drainChildWork(sessionId)
      await this.requireSuccessfulBarrier(sink()?.drained() ?? ok)
    }
    return !landed || !sink()?.hasLiveText()
  }

  async lifecycleBarrier(sessionId: string): Promise<StructuredAgentSessionSinkBarrier> {
    const barrier = await (this.eventSinks.get(sessionId)?.lifecycleBarrier() ??
      Promise.resolve({ ok: true } as const))
    if (!barrier.ok) {
      return barrier
    }
    await this.childWork?.drainChildWork(sessionId)
    return this.eventSinks.get(sessionId)?.lifecycleBarrier() ?? { ok: true }
  }

  async flushAllEventSinks(): Promise<void> {
    await Promise.all(
      [...this.eventSinks.values()].map((sink) => this.requireSuccessfulBarrier(sink.drained()))
    )
    await this.childWork?.drainChildWork()
  }

  private async requireSuccessfulBarrier(
    barrier: Promise<StructuredAgentSessionSinkBarrier>
  ): Promise<void> {
    const result = await barrier
    if (!result.ok) {
      throw result.error
    }
  }

  resolveRecovery(
    sessionId: string,
    options?: { holdForTerminalHost: boolean }
  ): Promise<'resolved' | 'unresolved' | 'not-applicable'> {
    return resolveStructuredSessionRecovery(
      {
        ...options,
        store: this.deps.store,
        probeRecord: (record) => this.probeRecord(record),
        now: () => this.deps.now?.() ?? Date.now(),
        ...(this.deps.stopOwnerProcess ? { stopOwnerProcess: this.deps.stopOwnerProcess } : {})
      },
      sessionId
    )
  }

  probeOwner(sessionId: string): Promise<AgentSessionOwnerProbe> {
    const record = this.deps.store.getRecord(sessionId)
    const lease = record?.lease
    if (!lease || (lease.ownerProcess === null && lease.claimStatus !== 'reserved')) {
      return Promise.resolve({ outcome: 'reservation-unused' })
    }
    // Live reservations require strict processless proof before another writer can spawn.
    return this.probeRecord(record)
  }

  probeRecord(record: AgentSessionRecord): Promise<AgentSessionOwnerProbe> {
    return (
      this.deps.probeOwner?.(record) ??
      Promise.resolve({
        outcome: 'indeterminate',
        reason: 'This host cannot probe structured session owners.'
      })
    )
  }
}
