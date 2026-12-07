import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { WorkerReadOnlyStartReceipt } from '../../../../../../../shared/orchestration/workers/worker-readonly-contract'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { RunRow, TaskRow } from '../../../../../orchestration/db/orchestration-records'
import {
  recordWorkerStartOutcome,
  type prepareWorkerStartCard
} from '../../../../../orchestration/workers/launch/worker-start-card'
import type { WorkerFollowUp } from '../follow-up/worker-follow-up-placement'
import { closeFailedSetupOnceRetryReady } from '../release/retried-worker-terminal-release'
import {
  joinWorkerStartWarnings,
  type OrchestrationWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import {
  EXISTING_WORKTREE_SETUP,
  type WorkerAgentPlacement
} from './placement/worker-start-agent-placement'
import { failWorkerStartWithReceipt } from './worker-start-receipt'
import { deliverAndSettleWorkerStartReadiness } from './readiness/worker-start-readiness-settlement'
import { handOverWhenReady } from './readiness/placed-worker-readiness'
import { rebindReusedStructuredWorker } from '../../structured-workers/orchestration-structured-worker-session'
import { clearPendingCarriedBriefBaselineCapture } from '../../../../../orchestration/workers/readonly/worker-readonly-orchestration'

export function handOverPlacedLocalWorker(
  args: Omit<
    Parameters<typeof deliverAndSettleWorkerStartReadiness>[0],
    'readinessDeadline' | 'onStage' | 'startupPromptCarried' | 'carriedPromptDelivery'
  > &
    Pick<
      Parameters<typeof handOverWhenReady>[0],
      'setupStage' | 'readiness' | 'launchedAt' | 'onHandedOver' | 'fail'
    > & {
      bindTerminal: () => void
      workerChat: boolean
      readinessDeadline: number
      onStage: (stage: string) => void
      carriedDelivery: () => Pick<
        Parameters<typeof deliverAndSettleWorkerStartReadiness>[0],
        'startupPromptCarried' | 'carriedPromptDelivery'
      >
      beforeHandOver?: () => Promise<WorkerReadOnlyStartReceipt | undefined>
      onReadOnlyReceiptUpdated?: (receipt: WorkerReadOnlyStartReceipt | undefined) => void
    }
): Promise<unknown> {
  const {
    bindTerminal,
    workerChat,
    readinessDeadline,
    setupStage,
    readiness,
    launchedAt,
    onHandedOver,
    fail,
    carriedDelivery,
    beforeHandOver,
    onReadOnlyReceiptUpdated,
    ...deliveryArgs
  } = args
  const handOver = async (deliveryDeadline = readinessDeadline): Promise<unknown> => {
    bindTerminal()
    if (workerChat) {
      rebindReusedStructuredWorker(deliveryArgs.terminalHandle, deliveryArgs.db)
    }
    let activeReadOnlyReceipt = deliveryArgs.readonlyReceipt
    if (beforeHandOver) {
      activeReadOnlyReceipt = (await beforeHandOver()) ?? activeReadOnlyReceipt
      onReadOnlyReceiptUpdated?.(activeReadOnlyReceipt)
    }
    return deliverAndSettleWorkerStartReadiness({
      ...deliveryArgs,
      ...carriedDelivery(),
      readonlyReceipt: activeReadOnlyReceipt,
      terminalRevealWarning: joinWorkerStartWarnings(
        deliveryArgs.terminalRevealWarning,
        activeReadOnlyReceipt?.warning
      ),
      readinessDeadline: deliveryDeadline
    })
  }
  return handOverWhenReady({
    runtime: deliveryArgs.runtime,
    structuredSession: deliveryArgs.structuredSession,
    workerChat,
    setupStage,
    readiness,
    timeoutMs: deliveryArgs.timeoutMs,
    readinessDeadline,
    launchedAt,
    receipt: {
      runId: deliveryArgs.run.id,
      taskId: deliveryArgs.task.id,
      launch: deliveryArgs.launchReceipt,
      mode: deliveryArgs.mode,
      readonly: deliveryArgs.readonlyReceipt,
      warning: joinWorkerStartWarnings(
        deliveryArgs.terminalRevealWarning,
        deliveryArgs.readonlyReceipt?.warning
      )
    },
    onSetupFailed: () => deliveryArgs.onStage('setup_wait'),
    handOver,
    bindTerminal,
    onHandedOver,
    fail
  })
}

export function createLocalWorkerStartOutcomeHandlers(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  run: RunRow
  task: TaskRow
  dispatchId: string
  retryOf: string | undefined
  reusedTerminal: boolean
  agent: TuiAgent | undefined
  launchReceipt: OrchestrationWorkerLaunchReceipt
  retryLaunchWarning: string | undefined
  followUp: WorkerFollowUp | undefined
  recordStart: ReturnType<typeof prepareWorkerStartCard>
  getState: () => {
    placed: WorkerAgentPlacement | undefined
    readonlyReceipt: WorkerReadOnlyStartReceipt | undefined
    mode: WorkerStartModeReceipt
    terminalHandle: string | undefined
    failedStage: string
  }
}) {
  const failStart = (error: unknown, stage?: string): Promise<unknown> => {
    clearPendingCarriedBriefBaselineCapture(args.dispatchId)
    const state = args.getState()
    return failWorkerStartWithReceipt({
      runtime: args.runtime,
      structuredSession: state.placed?.structuredSession ?? null,
      db: args.db,
      runId: args.run.id,
      taskId: args.task.id,
      dispatchId: args.dispatchId,
      failedStage: stage ?? state.failedStage,
      error,
      setup: state.placed?.setupReceipt ?? EXISTING_WORKTREE_SETUP,
      launch: state.placed?.launch ?? args.launchReceipt,
      mode: state.mode,
      readonly: state.readonlyReceipt,
      warning: joinWorkerStartWarnings(
        args.retryLaunchWarning,
        state.placed?.warning,
        state.readonlyReceipt?.warning
      )
    })
  }

  const recordOutcome = (outcome: unknown): void => {
    const state = args.getState()
    closeFailedSetupOnceRetryReady(args.runtime, args.db, args.retryOf, outcome)
    recordWorkerStartOutcome(args.recordStart, outcome, {
      reusedTerminal: args.reusedTerminal,
      dispatchId: args.dispatchId,
      taskId: args.task.id,
      workerAddress: state.terminalHandle,
      task: args.task.spec,
      agent: args.agent ?? null,
      followUp: args.followUp && {
        of: args.followUp.of,
        reopened: Boolean(state.placed?.reopened)
      }
    })
  }

  return { failStart, recordOutcome }
}
