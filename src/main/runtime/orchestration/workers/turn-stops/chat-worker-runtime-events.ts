import { ChatWorkerMoves } from './chat-worker-move'
import type { AgentTokenSpend } from '#shared/agent-session/agent-token-spend'
import type { AccountMove } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import { chatWorkerDispatches, escalateChatWorkerError } from './chat-worker-error-escalation'
import type {
  StructuredAgentSessionIdleDeath,
  StructuredAgentSessionRequestFailure
} from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { spendWorkerTokens, type StopLimitedWorker } from '../token-limit/worker-token-limit-stop'
import { workerStartOptions } from '../launch/worker-launch-observation'
import { workerTokenLimit } from '#shared/orchestration/workers/worker-token-limit'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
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
export async function chatWorkerRunLiveness(
  sessionId: string,
  afterRestart = false
): Promise<RunVerdict> {
  const host = getStructuredAgentSessionHost()
  const record = readStructuredAgentSessionRecord(sessionId)
  const lease = host?.deps.store.getRecord(sessionId)?.lease
  const run = chatWorkerSettledRun(sessionId)
  if (!host || !record || !lease || run === null) {
    return 'unverifiable'
  }
  if (host.reads.agentRunning(sessionId)) {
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
  const ask = () =>
    import('../../../../provider-relay/app-provider-relays')
      .then(({ providerRelayRunLiveness }) =>
        providerRelayRunLiveness(record, { observe: true, batch: afterRestart })
      )
      .then((relay): RunVerdict =>
        relay === 'gone' ? 'exited' : relay === 'kept' ? 'live' : 'unverifiable'
      )
      .catch((): RunVerdict => 'unverifiable')
  // No verdict from before the kept agents finished reattaching, and one ask for all waiting chats.
  if (afterRestart) {
    return ask()
  }
  return sharedRelayVerdict(`${sessionId}:${run}:${placement.fence}:${placement.relayId}`, ask)
}

export type ChatWorkerRuntimeEventsHost = {
  getTurnStopReportDeps(): WorkerTurnStopReportDeps
  getRuntimeId(): string
  botRequestFailed(failure: StructuredAgentSessionRequestFailure): void
  getOrchestrationDb(): OrchestrationDb | null
  stopWorker: StopLimitedWorker
}

/** Tells a chat worker's Run what became of its provider; the chat host raises each event. */
export class ChatWorkerRuntimeEvents {
  constructor(private readonly host: ChatWorkerRuntimeEventsHost) {}

  private readonly chatWorkerMoves = new ChatWorkerMoves()

  beginChatWorkerMove = (input: AccountMove) => {
    return this.chatWorkerMoves.begin(input, this.host.getTurnStopReportDeps())
  }

  /** A chat worker whose request settled failed tells the Run that dispatched it; a bot, its senders. */
  requestFailed(failure: StructuredAgentSessionRequestFailure): void {
    this.chatWorkerMoves.forward(
      failure,
      (request) =>
        void escalateChatWorkerError(request, this.host.getTurnStopReportDeps(), {
          runtimeId: this.host.getRuntimeId(),
          settledRun: chatWorkerSettledRun,
          runLiveness: chatWorkerRunLiveness,
          idleNow: (sessionId) =>
            chatWorkerSettledRun(sessionId) !== null &&
            getStructuredAgentSessionHost()?.reads.agentRunning(sessionId) === false
        }),
      (request) => this.host.botRequestFailed(request)
    )
  }

  /** Counts toward the limit of the worker this chat runs, and stops it there. */
  tokensSpent(sessionId: string, spend: AgentTokenSpend): void {
    void spendWorkerTokens(sessionId, spend, {
      db: this.host.getOrchestrationDb(),
      stopWorker: this.host.stopWorker,
      notify: this.host.getTurnStopReportDeps().notify
    })
  }

  /** Whether this chat runs a worker with a token limit. */
  limitsTokens(sessionId: string): boolean {
    const db = this.host.getOrchestrationDb()
    return (
      db !== null &&
      chatWorkerDispatches(sessionId, db).some(({ dispatch }) => {
        const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
        return worker && workerTokenLimit(workerStartOptions(worker.start_options)) !== undefined
      })
    )
  }

  /** A chat worker whose provider died between turns tells the Run that dispatched it. */
  providerDiedIdle(death: StructuredAgentSessionIdleDeath): void {
    reportChatWorkerProviderDeath(death, this.host.getTurnStopReportDeps())
  }

  /** A chat worker a person closed mid-work fails its Dispatch and tells the Run, as a closed terminal does. */
  closedByUser(closed: { sessionId: string; fence: number }): void {
    reportChatWorkerClosedByUser(
      closed,
      this.host.getRuntimeId(),
      this.host.getTurnStopReportDeps()
    )
  }
}
