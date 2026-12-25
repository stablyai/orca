import { formatTerminalStartFailure } from '../../../../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import {
  describeTerminalHostCapRefusal,
  readTerminalHostCapRefusal
} from '../../../../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import { OPERATOR_CLOSE_EXIT_CAUSE } from '../../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { isOperatorClosedTerminalError } from '../../../../../terminal/wait/terminal-wait-results'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { tearDownFailedWorkerStart } from './readiness/failed-worker-start-teardown'
import { reportFailedWorkerStart } from '../../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import {
  isUnknownWorkerStartOutcome,
  monitorWorkerSetup,
  type WorkerEffect,
  type createStructuredWorkerSessionForWorktree,
  type WorkerSetupReceipt
} from './placement/worker-placement-topology'
import {
  joinWorkerStartWarnings,
  type OrchestrationWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import { workerModelNotFoundStartWarning } from './launch/worker-model-warning'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { replaceDispatchCapabilities } from '../../../../../orchestration/terminal-authority/views/worker-terminal-redaction'
import { redactString } from '../../../../../../../shared/observability/redactor'
import { stripAnsiEscapeSequences } from '../../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../../../../../../shared/text/display-text-safety'
import { PLUGIN_HOOK_DENIED_CODE } from '../../../../../../../shared/plugins/contributions/plugin-hook-contribution'
import { PluginHookDeniedError } from '../../../../../../plugins/hooks/plugin-hook-dispatch'

type WorkerStartFailureArgs = {
  runtime: OrcaRuntimeService
  structuredSession: Awaited<ReturnType<typeof createStructuredWorkerSessionForWorktree>> | null
  db: OrchestrationDb
  runId: string
  taskId: string
  dispatchId: string
  failedStage: string
  error: unknown
  setup: WorkerSetupReceipt
  launch: OrchestrationWorkerLaunchReceipt
  mode: WorkerStartModeReceipt
  warning?: string
}

/** A worker report settles the Task; that proves the start, so older callers still see 'ready'. */
export function reportedWorkerOutcome(
  worker: WorkerDispatchRow | undefined
): 'succeeded' | 'failed' | undefined {
  return worker?.stage === 'settled' && (worker.state === 'succeeded' || worker.state === 'failed')
    ? worker.state
    : undefined
}

function settledWorkerStartReceipt(args: WorkerStartFailureArgs): unknown {
  const worker = args.db.getWorkerDispatch(args.dispatchId)
  const workerOutcome = reportedWorkerOutcome(worker)
  if (!worker || !workerOutcome) {
    return undefined
  }
  return {
    runId: args.runId,
    taskId: args.taskId,
    dispatchId: args.dispatchId,
    state: 'ready',
    stage: worker.stage,
    workerOutcome,
    setup: args.setup,
    launch: args.launch,
    mode: args.mode,
    effects: JSON.parse(worker.effects),
    residualResources: [],
    ...(args.warning ? { warning: args.warning } : {})
  }
}

export async function failWorkerStartWithReceipt(args: WorkerStartFailureArgs): Promise<unknown> {
  // A report that settled the Task outranks a late startup error, and keeps its session alive.
  const settled = settledWorkerStartReceipt(args)
  if (settled) {
    return settled
  }
  try {
    // Fail before awaiting teardown, so no report can settle between that check and this transition.
    return failedWorkerStartReceipt(args)
  } finally {
    await tearDownFailedWorkerStart({
      runtime: args.runtime,
      structuredSession: args.structuredSession,
      dispatchId: args.dispatchId,
      error: args.error
    })
  }
}

/** A refusing plugin is final, so the receipt names it instead of leaving it inside lastError. */
function readPluginHookDenial(error: unknown): PluginHookDeniedError['data'] | null {
  return error instanceof PluginHookDeniedError && error.code === PLUGIN_HOOK_DENIED_CODE
    ? error.data
    : null
}

// A launch's printed output or a plugin's reason can echo its injected capability or other secrets; the receipt must never carry them.
const scrubReceiptText = (text: string): string =>
  redactString(replaceDispatchCapabilities(text).value)

function failedWorkerStartReceipt(args: WorkerStartFailureArgs): unknown {
  const hostCap = readTerminalHostCapRefusal(args.error)
  const denial = readPluginHookDenial(args.error)
  const reason = scrubReceiptText(
    (hostCap && describeTerminalHostCapRefusal(hostCap, "the worker's terminal")) ??
      formatTerminalStartFailure(args.error) ??
      (args.error instanceof Error ? args.error.message : String(args.error))
  )
  const unknown = isUnknownWorkerStartOutcome(args.error)
  const worker = unknown
    ? args.db.markWorkerStartUnknown(args.dispatchId, args.failedStage, reason)
    : args.db.failWorkerStart(
        args.dispatchId,
        args.failedStage,
        reason,
        isOperatorClosedTerminalError(args.error)
          ? { terminationReason: OPERATOR_CLOSE_EXIT_CAUSE.kind }
          : undefined
      )
  const circuitBroken =
    !unknown && args.db.getDispatchContextById(args.dispatchId)?.status === 'circuit_broken'
  const modelWarning = workerModelNotFoundStartWarning({
    error: args.error,
    structuredSession: args.structuredSession,
    launch: args.launch
  })
  const rawWarning = joinWorkerStartWarnings(args.warning, modelWarning)
  const warning = rawWarning
    ? toSafeDisplayLine(stripAnsiEscapeSequences(rawWarning)) || undefined
    : undefined
  // A structured session is torn down below, so only a surface that stays can hold an unsent brief.
  if (unknown && !args.structuredSession) {
    void args.runtime.reportUnconfirmedWorkerStart(args.dispatchId).catch((error: unknown) => {
      console.warn('[orchestration] reporting an unconfirmed worker start failed', error)
    })
  } else if (!unknown) {
    reportFailedWorkerStart(
      args.db,
      worker,
      (handle, type) => args.runtime.notifyMessageArrived(handle, type),
      undefined,
      warning ? { warning } : undefined
    )
  }
  if (!unknown) {
    // Its setup may still fail; that outcome keeps the setup terminal open after release.
    monitorWorkerSetup({
      runtime: args.runtime,
      db: args.db,
      runId: args.runId,
      dispatchId: args.dispatchId,
      setupReceipt: args.setup,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this host wrote these effects from WorkerEffect[].
      effects: JSON.parse(worker.effects) as WorkerEffect[]
    })
  }
  // Offer cleanup for this start's still-owned resource, including a chat retaining its refused task.
  const residual = unknown ? undefined : args.db.getWorkerTerminalResourceByOwner(args.dispatchId)
  const releasable = residual?.ownership_state === 'owned'
  return {
    runId: args.runId,
    taskId: args.taskId,
    dispatchId: args.dispatchId,
    state: worker.state === 'start_unknown' ? 'outcome_unknown' : worker.state,
    stage: worker.stage,
    failedStage: args.failedStage,
    lastError: reason,
    ...(circuitBroken ? { circuitBroken: true } : {}),
    ...(hostCap ? { blockedReason: hostCap.code } : {}),
    ...(denial
      ? {
          blockedReason: PLUGIN_HOOK_DENIED_CODE,
          blockedBy: { ...denial, reason: scrubReceiptText(denial.reason) }
        }
      : {}),
    setup: args.setup,
    launch: args.launch,
    mode: args.mode,
    effects: JSON.parse(worker.effects) as unknown[],
    residualResources: JSON.parse(worker.residual_resources) as unknown[],
    ...(warning ? { warning } : {}),
    ...(releasable
      ? {
          recovery: `This start left a worker session open. Close it with: orca orchestration worker-release --dispatch ${args.dispatchId}`
        }
      : {}),
    ...(unknown
      ? {
          nextCommands: [
            `orca orchestration worker-show --dispatch ${args.dispatchId} --json`,
            `orca orchestration worker-abandon --dispatch ${args.dispatchId} --json`
          ]
        }
      : hostCap
        ? { nextCommands: ['orca orchestration worker-list --terminal-state reclaimable --json'] }
        : {})
  }
}
