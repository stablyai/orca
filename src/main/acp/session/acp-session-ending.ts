import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { providerStartupFailureFact } from '../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import type { AcpStructuredChild } from './children/acp-structured-child'

import type { StructuredAgentSessionEndedEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { closeObservationFromProcessResult } from '../../native-chat/agent-session-wire/termination/structured-agent-session-exit-observation'
import {
  UNVERIFIABLE_TURN_VERDICT,
  type StructuredAgentSessionTurnVerdict
} from '../../native-chat/agent-session-wire/termination/structured-agent-session-stale-turn-verdict'

import { providerExitStatusText } from '../../provider-process/provider-process-exit-status'
import { disposeAcpPermissionMode } from '../options/acp-deferred-permission-mode'
import type { AcpStructuredSession } from './acp-structured-session-contract'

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

export function endAcpStartingSession(
  session: AcpStructuredChild,
  observedAt: number,
  onEvent: ((event: StructuredAgentSessionEndedEvent) => void) | undefined
): void {
  if (session.ended) {
    return
  }
  session.ended = true
  session.exitObservedAt = observedAt
  session.dispose()
  const { connection } = session
  const kill = connection.lastCloseResult?.killDelivered && !connection.exited
  const closeObs = closeObservationFromProcessResult({
    closeResult: connection.lastCloseResult,
    pid: connection.pid,
    root: connection.exited ? 'exited' : 'unverifiable'
  })
  onEvent?.({
    ...closeObs,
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

/** Close a compacting session's journal before aborting its side-channel helper so abort cannot
 *  emit a user cancellation or promote steers onto a closing/dead child. */
export function closeAcpCompactingJournal(
  session: AcpStructuredSession,
  exited: boolean,
  at: number
): void {
  closeAcpSessionJournal(
    session,
    `${session.spec.agent} ACP agent ${exited ? 'exited' : 'closed by Orca'}`,
    undefined,
    exited && !session.closeRequested ? { state: 'interrupted', completedAt: at } : undefined,
    at
  )
}

/** Close journaling once; unproven exits remain unverifiable until the host settles them. */
export function closeAcpSessionJournal(
  session: AcpStructuredSession,
  reason: string,
  cause?: Error,
  verdict: StructuredAgentSessionTurnVerdict = UNVERIFIABLE_TURN_VERDICT,
  endedAt: number = Date.now()
): void {
  if (session.journalClosed !== null) {
    return
  }
  const closeObs = closeObservationFromProcessResult({
    closeResult: session.connection.lastCloseResult,
    pid: session.connection.pid,
    root: session.connection.exited ? 'exited' : 'unverifiable'
  })
  session.events?.observeExit?.(session.turns.heldSends, endedAt, closeObs)
  disposeAcpPermissionMode(session)
  session.historyCatchUp?.abort()
  session.journalClosed = reason
  session.prompts.clear()
  session.turns.end(reason, cause)
  session.lane.apply([{ type: 'session.ended', verdict, endedAt }])
  session.lane.flush()
  session.lane.dispose()
  session.unbindReadingControl?.()
}

export function endAcpStructuredSession(
  session: AcpStructuredSession,
  observedAt: number,
  onEvent: ((event: StructuredAgentSessionEndedEvent) => void) | undefined
): void {
  if (session.ended) {
    return
  }
  // Publishing the ending can re-enter cleanup, so attribution comes from before it.
  const failureClose = session.failureClose
  session.ended = true
  const closeObs = closeObservationFromProcessResult({
    closeResult: session.connection.lastCloseResult,
    pid: session.connection.pid,
    root: session.connection.exited ? 'exited' : 'unverifiable'
  })
  session.events?.observeExit?.(undefined, observedAt, closeObs)
  session.exitObservedAt = observedAt
  const stderr = session.connection.stderrTail()
  const how = providerExitStatusText(session.connection.exitStatus)
  // Orca's own close (stream loss, refusal) names the cause; the agent's stderr stays beside it.
  const lead = failureClose ?? session.journalClosed ?? `${session.spec.agent} ACP agent exited`
  const reason = session.closeRequested
    ? `${session.spec.agent} ACP agent closed by Orca`
    : `${lead}${how ? ` ${how}` : ''}${stderr ? `: ${stderr}` : ''}`
  // Spontaneous exit interrupts now; requested close leaves the host to revise an unverifiable turn.
  closeAcpSessionJournal(
    session,
    reason,
    undefined,
    session.closeRequested
      ? UNVERIFIABLE_TURN_VERDICT
      : { state: 'interrupted', completedAt: observedAt },
    observedAt
  )
  // The tail spans the whole run, so a startup warning can still be in it: a log, not the cause.
  const detail = providerDiagnostic([how, stderr].filter(Boolean).join('\n'), 'log')
  onEvent?.({
    ...closeObs,
    type: 'ended',
    ...(session.connection.lastCloseResult?.killDelivered && !session.connection.exited
      ? { deathEvidenceKind: 'kill-delivered' as const }
      : {}),
    ...(session.connection.exitStatus?.outcomeLost ? { outcomeLost: true as const } : {}),
    sessionId: session.sessionId,
    reason,
    failure:
      session.closeRequested || session.connection.exitStatus?.outcomeLost
        ? agentSessionFailureFact('hostFault')
        : agentSessionFailureFact('providerExited', detail ? { detail } : {}),
    cause: session.closeRequested ? 'requested-close' : 'unexpected-exit',
    ...(failureClose !== null && !session.closeRequested ? { closedByOrca: true as const } : {}),
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    ...(session.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {}),
    observedAt
  })
}
