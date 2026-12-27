import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { FederationAttachStartInput } from '../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  createWorkerBriefWriteGuard,
  sendGuardedWorkerBrief
} from '../../terminal/wait/launched-agent-write-guard'
import type { OrchestrationDb } from '../db/orchestration-db'
import { mayWorkerTakeBrief } from '../db/worker-dispatch/worker-awaiting-agent-stage'
import { sendAgentTurn } from '../turn-delivery/send-agent-turn'
import { resolveDeliveryDispatchCliTarget } from '../workers/launch/orchestration-cli-command'
import { buildDispatchPreamble } from '../workers/launch/worker-dispatch-preamble'

/** Types a federated worker's brief into its terminal on the receiving host. */
export async function deliverFederatedWorkerBrief(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  params: FederationAttachStartInput
  agent: TuiAgent | undefined
  terminalHandle: string
  requestId: string
}): Promise<RuntimeTerminalSend> {
  const { runtime, db, params, agent, terminalHandle } = args
  // A shell back at its prompt also reads as ready, so the brief needs the agent found in front.
  const briefGuard = createWorkerBriefWriteGuard(runtime, agent, !params.terminal)
  const body = buildDispatchPreamble({
    taskId: params.taskId,
    dispatchId: params.dispatchId,
    taskSpec: params.taskSpec,
    coordinatorHandle: 'Run home (relayed by Orca)',
    workerHandle: terminalHandle,
    devMode: params.devMode,
    // Enforce the execution host's nesting cap using its own setting.
    canDispatchSubWorkers: (params.depth ?? 1) < runtime.getNestedWorkerMaxDepth(),
    subWorkersInOwnRun: true,
    ...(await resolveDeliveryDispatchCliTarget(runtime, terminalHandle, {
      recheckLiveForeground: Boolean(params.terminal),
      fallbackAgent: params.terminal ? null : agent
    }))
  })
  return await sendGuardedWorkerBrief(
    briefGuard,
    () => mayWorkerTakeBrief(db.remoteAttachments.getRemoteDispatchAttachment(params.dispatchId)),
    (write) =>
      sendAgentTurn({
        kind: 'terminal',
        input: runtime.parts.input,
        handle: terminalHandle,
        ...write,
        refuseComposerDraft: Boolean(params.terminal),
        turn: { purpose: 'dispatch-preamble', operationId: args.requestId, body }
      })
  )
}
