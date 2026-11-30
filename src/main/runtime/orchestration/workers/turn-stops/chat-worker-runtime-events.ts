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

type RunVerdict = 'live' | 'unverifiable' | 'exited'

// A relay verdict lists the daemon's relays, so each recovering worker asks at most once a minute, and
// concurrent failures of one worker share one ask. Expired entries go once the map doubles, so it holds
// only the workers failing within about a minute, at amortized constant cost.
const RELAY_ASK_INTERVAL_MS = 60_000
const relayAsks = new Map<string, { at: number; verdict: Promise<RunVerdict> }>()
let relayAsksPruneAt = 256

function pruneRelayAsks(now: number): void {
  if (relayAsks.size < relayAsksPruneAt) {
    return
  }
  for (const [sessionId, ask] of relayAsks) {
    if (now - ask.at >= RELAY_ASK_INTERVAL_MS) {
      relayAsks.delete(sessionId)
    }
  }
  relayAsksPruneAt = Math.max(256, relayAsks.size * 2)
}

/** A refused restart proves nothing until the lease is adjudicated and no owner handoff (a start
 *  proving itself, or recovery of one it could not stop) is under way. */
function chatWorkerLeaseSettled(sessionId: string): boolean {
  const lease = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.lease
  return (
    lease !== undefined &&
    !lease.unreconciled &&
    lease.claimStatus !== 'conflicted' &&
    lease.handoffStage === null
  )
}

/** Never starts or asks an agent. `exited` only on positive proof: nothing runs it here (no attached
 *  agent, no start under way), and either the host recorded its last owner's death or its relay is
 *  proven gone. A released owner with no death evidence (recovery that couldn't prove it gone) is
 *  unverifiable. */
async function chatWorkerRunLiveness(sessionId: string): Promise<RunVerdict> {
  const host = getStructuredAgentSessionHost()
  const record = readStructuredAgentSessionRecord(sessionId)
  const lease = host?.deps.store.getRecord(sessionId)?.lease
  if (!host || !record || !lease || !chatWorkerLeaseSettled(sessionId)) {
    return 'unverifiable'
  }
  if (host.agentRunning(sessionId)) {
    return 'live'
  }
  if (agentSessionRunPlacement(record)?.kind !== 'relayed') {
    return lease.deathEvidence !== null ? 'exited' : 'unverifiable'
  }
  const now = Date.now()
  const asked = relayAsks.get(sessionId)
  if (asked && now - asked.at < RELAY_ASK_INTERVAL_MS) {
    return asked.verdict
  }
  pruneRelayAsks(now)
  const verdict = import('../../../../provider-relay/app-provider-relays')
    .then(({ providerRelayRunLiveness }) => providerRelayRunLiveness(record, { observe: true }))
    .then((relay): RunVerdict =>
      relay === 'gone' ? 'exited' : relay === 'kept' ? 'live' : 'unverifiable'
    )
    .catch((): RunVerdict => 'unverifiable')
  relayAsks.set(sessionId, { at: now, verdict })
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
