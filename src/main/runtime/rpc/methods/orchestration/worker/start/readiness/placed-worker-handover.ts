import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  RunRow,
  TaskRow
} from '../../../../../../orchestration/db/orchestration-records'
import type { RetainedSessionPin } from '../../../../../../orchestration/db/worker-terminal/retained-session-of-retry'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import { rebindReusedStructuredWorker } from '../../../structured-workers/orchestration-structured-worker-session'
import type { placedWorkerParty } from '../../follow-up/worker-follow-up-placement'
import type { WorkerAgentPlacement } from '../placement/worker-start-agent-placement'
import { requireWorkerAuthority, type WorkerEffect } from '../placement/worker-placement-topology'
import { deliverAndSettleWorkerStartReadiness } from './worker-start-readiness-settlement'

/** Binds a placed worker terminal (capturing its write fence synchronously) and delivers its brief. */
export function createPlacedWorkerHandover(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  run: RunRow
  task: TaskRow
  dispatch: DispatchContextRow
  placement: WorkerAgentPlacement
  handle: string
  authority: ReturnType<typeof placedWorkerParty>['authority']
  workerChat: ReturnType<typeof placedWorkerParty>['workerChat']
  external: boolean
  retained: { assertStarting: (dispatchId: string) => void } | undefined
  retainedSessionOfRetry: RetainedSessionPin | undefined
  sleptIncarnation: string | null
  coordinatorHandle: string
  devMode: boolean | undefined
  requestId: string
  agent: string | null
  mode: WorkerStartModeReceipt
  timeoutMs: number
  readinessDeadline: number
  effects: WorkerEffect[]
  warning: string | undefined
  onStage: (stage: 'dispatch_input' | 'turn_observation') => void
}): {
  bindTerminal: () => void
  handOver: (deliveryDeadline?: number) => Promise<unknown>
} {
  const { runtime, db, placement, handle } = args
  // Captured in the bind's own tick so every brief write is fenced to the exact bound process.
  let expectedBinding: AgentPromptExpectedBinding | undefined

  const bindTerminal = (): void => {
    if (args.retained) {
      return args.retained.assertStarting(args.dispatch.id)
    }
    if (args.retainedSessionOfRetry && runtime.sleptAgentProcessIncarnation(handle)) {
      throw new OrchestrationError(
        'worker_identity_changed',
        `The session Dispatch ${args.retainedSessionOfRetry.ownerDispatchId} retained went to sleep before the retry was handed over, so no brief was sent.`
      )
    }
    const terminalAuthority = args.authority ?? requireWorkerAuthority(runtime, handle)
    const recipient = args.retainedSessionOfRetry
      ? runtime.getTerminalPromptRequestBinding(handle)
      : undefined
    db.prepareStartingWorkerAuthority({
      dispatchId: args.dispatch.id,
      handle,
      ...terminalAuthority,
      worktreeId: placement.worktree.id,
      effects: args.effects,
      setupState: placement.setupReceipt.state,
      terminalOwnership: args.external ? 'external' : 'created',
      sleptProcessIncarnation: args.sleptIncarnation,
      retainedSessionOfRetry: args.retainedSessionOfRetry
    })
    expectedBinding = recipient
  }

  const handOver = async (deliveryDeadline = args.readinessDeadline): Promise<unknown> => {
    bindTerminal()
    if (args.workerChat) {
      rebindReusedStructuredWorker(handle, db)
    }
    return deliverAndSettleWorkerStartReadiness({
      runtime,
      db,
      expectedBinding,
      run: args.run,
      task: placement.extraSpec
        ? { ...args.task, spec: `${args.task.spec}\n\n${placement.extraSpec}` }
        : args.task,
      dispatchId: args.dispatch.id,
      dispatchDepth: args.dispatch.depth,
      structuredSession: placement.structuredSession,
      terminalHandle: handle,
      coordinatorHandle: args.coordinatorHandle,
      devMode: args.devMode,
      requestId: args.requestId,
      agent: args.agent,
      launchedAgent: args.external || args.workerChat ? null : args.agent,
      setupReceipt: placement.setupReceipt,
      launchReceipt: placement.launch,
      mode: args.mode,
      timeoutMs: args.timeoutMs,
      readinessDeadline: deliveryDeadline,
      effects: args.effects,
      terminalRevealWarning: args.warning,
      onStage: args.onStage
    })
  }

  return { bindTerminal, handOver }
}
