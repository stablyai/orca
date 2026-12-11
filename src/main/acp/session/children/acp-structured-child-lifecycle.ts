import '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionAcquisitionRootExitObservedError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { ProviderAcquisitionStarts } from '../../../provider-process/provider-acquisition-starts'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isAcpReadySession, type AcpStructuredChild } from './acp-structured-child'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import { closeAcpSessionJournal, endAcpStructuredSession } from '../acp-session-ending'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { withProviderSpawnAbsence } from '../../../provider-process/provider-executable-missing'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import {
  ACP_STOP_GRACE_MS,
  type AcpStructuredSessionAdapterDeps
} from '../acp-structured-session-adapter-deps'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { windDownAcpTurn } from '../../turns/acp-structured-stop'
import { AcpAgentExitedError } from '../../transport/acp-errors'
import { AgentSessionStartEndings } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { acpRefusedStart, acpStartFailure } from '../start/acp-startup-outcome'
import { acpPoisonedSessionRow } from '../start/acp-session-reopen-failure'
import * as resumeCursor from '../../options/acp-resume-cursor-sync'

/** An agent that never ran names its missing CLI or folder; any other end while starting is its exit. */
function acpStartupEndFailure(session: AcpStructuredChild): SubmissionRejectionFact {
  const stderr = session.connection.stderrTail()
  if (session.closeRequested) {
    return agentSessionFailureFact('hostStopped', { detail: providerDiagnostic(stderr, 'person') })
  }
  const absence = session.connection.spawnAbsence
  if (session.connection.exitStatus?.outcomeLost) {
    return agentSessionFailureFact('hostFault')
  }
  return absence
    ? providerStartupFailureFact(withProviderSpawnAbsence(new Error(stderr), absence))
    : agentSessionFailureFact('providerExited', { detail: providerDiagnostic(stderr, 'person') })
}

export class AcpStructuredChildren {
  readonly sessions = new Map<string, AcpStructuredChild>()
  /** Children that ended before they were ready answer for that ending, open included. */
  readonly endings = new AgentSessionStartEndings()
  /** Per chat, its acquisition that reattached a kept agent which had already ended. */
  readonly endedBeforeAcquire = new Map<string, string>()
  readonly starts = new ProviderAcquisitionStarts<AcpStructuredConnection>()
  // Resumed provider sessions that failed with a poisoned model key are replaced on next start.
  private readonly poisonedProviderSessions = new BoundedMap<string, true>({ maxEntries: 2_048 })
  private readonly staleModelRetried = new BoundedMap<string, true>({ maxEntries: 2_048 })
  readonly pendingBackgroundWrites = new Set<Promise<void>>()
  constructor(private readonly deps: AcpStructuredSessionAdapterDeps) {}
  drainPendingWrites = () =>
    resumeCursor.drainAcpPendingWrites(this.pendingBackgroundWrites, this.sessions)

  claimStaleModelRecycle = (sessionId: string, clientMessageId: string): boolean => {
    const key = `${sessionId}:${clientMessageId}`
    if (this.staleModelRetried.has(key)) {
      return false
    }
    this.staleModelRetried.set(key, true)
    this.sessions.get(sessionId)?.connection.retireSharedServer?.()
    return true
  }

  isPoisonedSession = (providerSessionId: string): boolean =>
    this.poisonedProviderSessions.has(providerSessionId)

  clearPoisonedSession = (providerSessionId: string): void => {
    this.poisonedProviderSessions.delete(providerSessionId)
  }
  capturePendingOutput: StructuredAgentSessionAdapter['capturePendingOutput'] = (input) => {
    const session = this.sessions.get(input.sessionId)
    if (
      !session ||
      !isAcpReadySession(session) ||
      session.fence !== input.fence ||
      session.acquisitionGeneration !== input.generation
    ) {
      return undefined
    }
    const { turns, lane } = session
    const pending = turns.capturePendingSend(input.clientMessageId)
    return () =>
      session.journalClosed === null &&
      (pending() || lane.hasPendingDiagnostic(input.clientMessageId))
  }

  stopAfterFailure(sessionId: string, reason: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    // An ending already under way (agent exit, requested close) keeps its own attribution.
    if (session && !session.ended && !session.closeRequested) {
      session.failureClose ??= reason
    }
    return this.stop(sessionId, false).catch((error: unknown) => {
      const logger = neverThrowingStructuredAgentSessionLogger(
        this.deps.logger ?? createStructuredAgentSessionLogger()
      )
      logger.warn('ACP failed-child cleanup failed', {
        scope: 'acp-child-cleanup',
        sessionId,
        error
      })
      return false
    })
  }

  /** Orca ends the run itself: its turn ends interrupted now, so a reply the agent still sends
   *  before it exits can't settle it, then the child stops. */
  interrupt(sessionId: string, reason: string): void {
    const session = this.sessions.get(sessionId)
    if (session && isAcpReadySession(session) && !session.closeRequested) {
      session.failureClose ??= reason
      const interrupted = { state: 'interrupted' as const, completedAt: this.now() }
      closeAcpSessionJournal(session, reason, new Error(reason), interrupted)
    }
    void this.stopAfterFailure(sessionId, reason)
  }

  /** Close a child ignoring steer cancellation; held steers return only once exit is proven. */
  recycleAfterCancelTimeout(sessionId: string, reason: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !isAcpReadySession(session)) {
      return
    }
    if (
      session.ended ||
      session.closeRequested ||
      session.failureClose !== null ||
      session.journalClosed !== null
    ) {
      session.turns.steerCancel.clear()
      return
    }
    session.closeRequested = true
    void this.stopAfterFailure(sessionId, reason).then((proven) => {
      if (!proven && !session.ended && session.journalClosed === null) {
        session.turns.steerCancel.clear()
        closeAcpSessionJournal(session, reason, new Error(reason))
      }
    })
  }

  /** Requires root exit; reports unproven descendant cleanup separately. */
  async close(sessionId: string, requested = true): Promise<boolean> {
    const connection = this.sessions.get(sessionId)?.connection
    const failed = this.starts.failedConnection(sessionId)
    const closed = await this.stop(sessionId, requested)
    const result = connection?.lastCloseResult ?? failed?.lastCloseResult
    if (closed && result?.killDelivered && result.root !== 'exited') {
      throw new AgentSessionAcquisitionRootExitObservedError(
        new Error('ACP writer killed'),
        'kill-delivered'
      )
    }
    if (closed && connection?.processTreeUnproven) {
      throw new AgentSessionAcquisitionRootExitObservedError(
        new Error(
          `${this.deps.spec.agent} ACP agent exited, but its process tree was not proven gone`
        )
      )
    }
    return closed
  }

  /** Requires exit of both the failed-start child and the session child, if present. */
  async stop(sessionId: string, requested = true): Promise<boolean> {
    const [failedStart, session] = await Promise.all([
      this.starts.stopFailed(sessionId),
      this.stopSession(sessionId, requested)
    ])
    return failedStart && session
  }

  async closeAll(tasks: (Promise<boolean | void> | undefined)[]): Promise<void> {
    this.poisonedProviderSessions.clear()
    this.staleModelRetried.clear()
    const ids = new Set([...this.sessions.keys(), ...this.starts.failedSessionIds()])
    // The host aborts in-progress starts before this teardown.
    const results = await Promise.allSettled([
      ...[...ids].map((sessionId) => this.stop(sessionId, true)),
      ...tasks
    ])
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') {
      throw failure.reason
    }
    if (results.some((result) => result.status === 'fulfilled' && result.value === false)) {
      throw new Error('an ACP agent child could not be proven stopped')
    }
  }

  private async stopSession(sessionId: string, requested: boolean): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return true
    }
    await resumeCursor.drainAcpResumeCursorWrite(session)
    if (session.ended) {
      return true
    }
    if (!isAcpReadySession(session)) {
      session.closeRequested ||= requested && session.journalClosed === null
      session.dispose()
      session.closing ??= session.connection
        .close()
        .then((proven) => {
          if (proven) {
            this.finish(session, session.exitObservedAt ?? this.now())
          } else if (session.connection.sharedHasLiveSiblings) {
            session.releaseSpawnWindow?.()
          }
          return proven
        })
        .finally(() => {
          session.closing = undefined
        })
      return session.closing
    }
    if (requested && session.journalClosed === null) {
      // Allow the running turn to settle before closing the process.
      session.historyCatchUp?.abort()
      session.closeRequested = true
      await windDownAcpTurn(session, this.stopGraceMs())
      await resumeCursor.drainAcpResumeCursorWrite(session)
      if (session.ended) {
        return true
      }
    }
    // Preserve a connection loss's cause across later Stop calls.
    if (session.journalClosed === null) {
      session.closeRequested ||= requested
      session.lane.flush()
    }
    const proven = await session.connection.close()
    await resumeCursor.drainAcpResumeCursorWrite(session)
    if (proven) {
      this.finish(session, session.exitObservedAt ?? this.now())
    }
    return proven
  }

  finish(session: AcpStructuredChild, observedAt: number): void {
    if (isAcpReadySession(session)) {
      endAcpStructuredSession(session, observedAt, this.deps.onEvent)
    } else if (!session.ended) {
      session.ended = true
      session.exitObservedAt = observedAt
      session.dispose()
      const { connection } = session
      const kill = connection.lastCloseResult?.killDelivered && !connection.exited
      this.deps.onEvent?.({
        type: 'ended',
        ...(kill ? { deathEvidenceKind: 'kill-delivered' as const } : {}),
        ...(connection.exitStatus?.outcomeLost ? { outcomeLost: true as const } : {}),
        sessionId: session.sessionId,
        fence: session.fence,
        acquisitionGeneration: session.acquisitionGeneration,
        ...(session.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {}),
        observedAt,
        cause: session.closeRequested ? 'requested-close' : 'unexpected-exit',
        reason: connection.stderrTail() || `${session.spec.agent} ACP agent ended while starting`,
        failure: acpStartupEndFailure(session)
      })
    }
    resumeCursor.trackAcpBackgroundWrite(this.pendingBackgroundWrites, session.resumeCursorWrite)
    if (this.sessions.get(session.sessionId) === session) {
      this.sessions.delete(session.sessionId)
    }
  }

  /** Taken when the process exit is first seen, so a start settling meanwhile cannot miss it. A
   *  connection Orca closed first keeps that cause; only a bare exit is the agent's own. */
  recordExit(
    sessionId: string,
    generation: string,
    connection: AcpStructuredConnection,
    lost?: Error
  ): void {
    const detail =
      connection.stderrTail() || `${this.deps.spec.agent} ACP agent ended while starting`
    const exited = withProviderSpawnAbsence(
      lost ?? new AcpAgentExitedError(detail, connection.stderrTail()),
      connection.spawnAbsence
    )
    withLostProviderOutcome(exited, connection.exitStatus)
    this.endings.record(
      sessionId,
      generation,
      lost ? acpRefusedStart(exited) : acpStartFailure(exited)
    )
  }

  private recordEnding(session: AcpStructuredChild, error: Error): void {
    this.endings.record(session.sessionId, session.acquisitionGeneration, acpStartFailure(error))
  }

  /** Close the journal on protocol loss; notify the host after process exit is proven. */
  connectionLost(session: AcpStructuredChild | null, error: Error): void {
    if (
      !session ||
      this.sessions.get(session.sessionId) !== session ||
      session.journalClosed !== null
    ) {
      return
    }
    // Orca refusing what the agent wrote outranks the exit its cleanup then causes.
    this.recordEnding(session, error)
    if (!isAcpReadySession(session)) {
      session.historyCatchUp?.abort()
      session.journalClosed = error.message || error.name
      return
    }
    if (session.resumed && session.spec.dialect.replacesPoisonedSession?.(error)) {
      const providerSessionId = session.lane.translator.providerSessionId
      this.poisonedProviderSessions.set(providerSessionId, true)
      session.lane.apply([acpPoisonedSessionRow(providerSessionId)])
    }
    const reason = `${session.spec.agent} ACP connection closed: ${error.message || error.name}`
    // Record the cause first: publishing the close can re-enter cleanup through a refused write.
    session.failureClose ??= reason
    // Exit is unproven on transport loss; never auto-requeue held steers ahead of a live child.
    session.turns.steerCancel.clear()
    closeAcpSessionJournal(session, reason, error)
    void this.stopAfterFailure(session.sessionId, reason)
  }

  private readonly stopGraceMs = (): number => this.deps.stopGraceMs ?? ACP_STOP_GRACE_MS
  private readonly now = (): number => (this.deps.now ?? Date.now)()
}
