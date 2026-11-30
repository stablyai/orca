import type { OrcaRuntimeWithGetPtyRecordForPaneKey } from '../../mailbox/routing/terminal-pane-mail-routing'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import type {
  StructuredAgentSessionIdleDeath,
  StructuredAgentSessionRequestFailure
} from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { AdmittedMessage } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { RuntimeStructuredAgentHost } from '../../../agent-session/installation/runtime-structured-agent-host'
import { readStructuredAgentSessionRecord } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRunPlacement } from '../../../../../shared/agent-session/lifecycle/agent-session-run-placement'

// A relay verdict lists the daemon's relays, so a worker failing over and over asks at most once a minute.
const RELAY_ASK_INTERVAL_MS = 60_000
const relayAsks = new Map<string, { at: number; verdict: 'live' | 'unverifiable' | 'exited' }>()

/** A refused restart proves nothing until the lease is adjudicated, holds no process this host has not
 *  proven gone, and no owner handoff (a start proving itself, or recovery of one it could not stop) is under way. */
function chatWorkerLeaseSettled(sessionId: string): boolean {
  const lease = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.lease
  return (
    lease !== undefined &&
    !lease.unreconciled &&
    lease.claimStatus !== 'conflicted' &&
    lease.handoffStage === null &&
    (lease.ownerProcess === null || lease.deathEvidence !== null)
  )
}

/** Never starts or asks an agent. `exited` only when nothing runs it here (no attached agent, no
 *  start under way, its lease settled as this host's) and its last run either ran in the app or its
 *  relay is proven gone. The failure's own delivery just listed the relays, so this ask is usually
 *  served from that listing's cache. */
async function chatWorkerRunLiveness(
  sessionId: string
): Promise<'live' | 'unverifiable' | 'exited'> {
  const host = getStructuredAgentSessionHost()
  const record = readStructuredAgentSessionRecord(sessionId)
  if (!host || !record || !chatWorkerLeaseSettled(sessionId)) {
    return 'unverifiable'
  }
  if (host.agentRunning(sessionId)) {
    return 'live'
  }
  // A run with no recorded placement ran in the app, as one before relays did, and ended with it.
  if (agentSessionRunPlacement(record)?.kind !== 'relayed') {
    return 'exited'
  }
  const asked = relayAsks.get(sessionId)
  if (asked && Date.now() - asked.at < RELAY_ASK_INTERVAL_MS) {
    return asked.verdict
  }
  const { providerRelayRunLiveness } =
    await import('../../../../provider-relay/app-provider-relays')
  const relay = await providerRelayRunLiveness(record, { observe: true })
  const verdict = relay === 'gone' ? 'exited' : relay === 'kept' ? 'live' : 'unverifiable'
  relayAsks.delete(sessionId)
  relayAsks.set(sessionId, { at: Date.now(), verdict })
  if (relayAsks.size > 256) {
    relayAsks.delete(relayAsks.keys().next().value ?? '')
  }
  return verdict
}

export abstract class RuntimeChatWorkerEvents extends RuntimeStructuredAgentHost {
  abstract onStructuredSessionStatusForMail(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>

  abstract onStructuredSessionTabHidden(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>

  abstract structuredChatMailOwed(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>

  /** A message a chat took; the connector seam keeps its turn's source for the chat's thread. */
  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  /** A chat worker whose request settled failed tells the Run that dispatched it; a bot, its senders. */
  onStructuredRequestFailureForErrorMail(failure: StructuredAgentSessionRequestFailure): void {
    void escalateChatWorkerError(failure, this.workerTurnStopReportDeps, {
      runtimeId: this.getRuntimeId(),
      leaseSettled: chatWorkerLeaseSettled,
      runLiveness: chatWorkerRunLiveness,
      idleNow: (sessionId) =>
        chatWorkerLeaseSettled(sessionId) &&
        getStructuredAgentSessionHost()?.agentRunning(sessionId) === false
    })
    this.botSessions.requestFailed(failure)
  }

  /** A chat worker whose provider died between turns tells the Run that dispatched it. */
  onStructuredIdleProviderDeathForMail(death: StructuredAgentSessionIdleDeath): void {
    reportChatWorkerProviderDeath(death, this.workerTurnStopReportDeps)
  }

  /** A chat worker a person closed mid-work fails its Dispatch and tells the Run, as a closed terminal does. */
  onStructuredUserClosedProviderForMail(closed: { sessionId: string; fence: number }): void {
    reportChatWorkerClosedByUser(closed, this.getRuntimeId(), this.workerTurnStopReportDeps)
  }
}
