import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createWorkerBriefWriteGuard } from '../../terminal/wait/launched-agent-write-guard'
import { sendAgentTurn } from '../turn-delivery/send-agent-turn'
import { resolveDeliveryDispatchCliTarget } from '../workers/launch/orchestration-cli-command'
import { buildDispatchPreamble } from '../workers/launch/worker-dispatch-preamble'

export async function sendFederatedDispatchPreamble(args: {
  runtime: OrcaRuntimeService
  terminalHandle: string
  agent: TuiAgent | undefined
  requestId: string
  taskId: string
  dispatchId: string
  taskSpec: string
  devMode: boolean | undefined
  depth: number | undefined
  readonly: boolean | undefined
  reusesTerminal: boolean
}) {
  const { runtime, terminalHandle, agent, reusesTerminal } = args
  // A shell back at its prompt also reads as ready, so the brief needs the agent found in front.
  const briefGuard = createWorkerBriefWriteGuard(runtime, agent, !reusesTerminal)
  return sendAgentTurn({
    kind: 'terminal',
    runtime,
    handle: terminalHandle,
    ...(briefGuard ? { beforeWrite: briefGuard.beforeWrite } : {}),
    turn: {
      purpose: 'dispatch-preamble',
      operationId: args.requestId,
      body: buildDispatchPreamble({
        taskId: args.taskId,
        dispatchId: args.dispatchId,
        taskSpec: args.taskSpec,
        coordinatorHandle: 'Run home (relayed by Orca)',
        workerHandle: terminalHandle,
        devMode: args.devMode,
        // Enforce the execution host's nesting cap using its own setting.
        canDispatchSubWorkers: (args.depth ?? 1) < runtime.getNestedWorkerMaxDepth(),
        subWorkersInOwnRun: true,
        ...(args.readonly ? { readonly: true } : {}),
        ...(await resolveDeliveryDispatchCliTarget(runtime, terminalHandle, {
          recheckLiveForeground: reusesTerminal,
          fallbackAgent: reusesTerminal ? null : agent
        }))
      })
    }
  }).finally(() => briefGuard?.dispose())
}
