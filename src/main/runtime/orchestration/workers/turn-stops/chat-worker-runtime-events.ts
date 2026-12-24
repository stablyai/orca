import { ChatWorkerMoves } from './chat-worker-move'
import type { AccountMove } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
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
import { providerRelayRoute } from '../../../../provider-relay/provider-relay-route'
import {
  sharedRelayVerdict,
  type ChatWorkerRunVerdict as RunVerdict
} from './chat-worker-relay-verdicts'

/** A refused restart proves nothing until the lease is adjudicated and no owner handoff (a start
 *  proving itself, or recovery of one it could not stop) is under way. Its run fence names the run. */
function chatWorkerSettledRun(sessionId: string): number | null {
  const lease = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.lease
  return lease !== undefined &&
    !lease.unreconciled &&
    lease.claimStatus !== 'conflicted' &&
    lease.handoffStage === null
    ? lease.runtimeFence
    : null
}

/** Never starts or asks an agent. `exited` only on positive proof: nothing runs it here (no attached
 *  agent, no start under way), and either the host recorded its last owner's death or its relay is
 *  proven gone. A released owner with no death evidence (recovery that couldn't prove it gone) is
 *  unverifiable. */
async function chatWorkerRunLiveness(sessionId: string): Promise<RunVerdict> {
  const host = getStructuredAgentSessionHost()
  const record = readStructuredAgentSessionRecord(sessionId)
  const lease = host?.deps.store.getRecord(sessionId)?.lease
  const run = chatWorkerSettledRun(sessionId)
  if (!host || !record || !lease || run === null) {
    return 'unverifiable'
  }
  if (host.agentRunning(sessionId)) {
    return 'live'
  }
  const placement = agentSessionRunPlacement(record)
  if (placement?.kind !== 'relayed') {
    return lease.deathEvidence !== null ? 'exited' : 'unverifiable'
  }
  // Without a route the relay check answers gone before asking its daemon, which may still run it.
  if (!providerRelayRoute()) {
    return 'unverifiable'
  }
  // Keyed by run: a newer run of this chat never reads an earlier run's verdict.
  return sharedRelayVerdict(`${sessionId}:${run}:${placement.fence}:${placement.relayId}`, () =>
    import('../../../../provider-relay/app-provider-relays')
      .then(({ providerRelayRunLiveness }) => providerRelayRunLiveness(record, { observe: true }))
      .then((relay): RunVerdict =>
        relay === 'gone' ? 'exited' : relay === 'kept' ? 'live' : 'unverifiable'
      )
      .catch((): RunVerdict => 'unverifiable')
  )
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

  private readonly chatWorkerMoves = new ChatWorkerMoves()

  beginChatWorkerMove = (input: AccountMove) => {
    this.getExistingOrchestrationDb()
    return this.chatWorkerMoves.begin(input, this.workerTurnStopReportDeps)
  }

  /** A chat worker whose request settled failed tells the Run that dispatched it; a bot, its senders. */
  onStructuredRequestFailureForErrorMail(failure: StructuredAgentSessionRequestFailure): void {
    this.chatWorkerMoves.forward(
      failure,
      (request) =>
        void escalateChatWorkerError(request, this.workerTurnStopReportDeps, {
          runtimeId: this.getRuntimeId(),
          settledRun: chatWorkerSettledRun,
          runLiveness: chatWorkerRunLiveness,
          idleNow: (sessionId) =>
            chatWorkerSettledRun(sessionId) !== null &&
            getStructuredAgentSessionHost()?.agentRunning(sessionId) === false
        }),
      (request) => this.botSessions.requestFailed(request)
    )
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
