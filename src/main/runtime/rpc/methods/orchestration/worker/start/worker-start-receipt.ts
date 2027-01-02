import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import { errorMessage } from '#shared/errors/error-message'
import { readableWslDistroHoldText } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { formatTerminalStartFailure } from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import {
  describeTerminalHostCapRefusal,
  readTerminalHostCapRefusal
} from '#shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import { OPERATOR_CLOSE_EXIT_CAUSE } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { isOperatorClosedTerminalError } from '../../../../../terminal/wait/terminal-wait-results'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { tearDownFailedWorkerStart } from './readiness/failed-worker-start-teardown'
import { reportFailedWorkerStart } from '../../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import {
  readWorkerStartScreen,
  reportNeverReadyWorkerStart
} from '../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { workerAgentFallbackHandOff } from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { isAgentExitedBeforeReady } from './readiness/worker-start-never-ready'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { agentFallbackFailureTrigger } from '#shared/agent-session/failures/agent-fallback-failure-trigger'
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
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { replaceDispatchCapabilities } from '../../../../../orchestration/terminal-authority/views/worker-terminal-redaction'
import { redactString } from '#shared/observability/redactor'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'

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

function settledWorkerStartReceipt(args: WorkerStartFailureArgs): WorkerStartReceipt | undefined {
  const worker = args.db.workerDispatches.getWorkerDispatch(args.dispatchId)
  // A launch carrying a brief binds early. Its exit can settle and report before readiness fails.
  if (!args.structuredSession && worker?.state === 'failed' && worker.stage === 'process_exited') {
    return failedWorkerStartReceipt(args, { exited: worker })
  }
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

export async function failWorkerStartWithReceipt(
  args: WorkerStartFailureArgs
): Promise<WorkerStartReceipt> {
  // Read before the settled check, so nothing awaits between it and the failure.
  const exitScreen = await readExitedAgentScreen(args)
  // A report that settled the Task outranks a late startup error, and keeps its session alive.
  const settled = settledWorkerStartReceipt(args)
  if (settled) {
    return settled
  }
  try {
    // Fail before awaiting teardown, so no report can settle between that check and this transition.
    return failedWorkerStartReceipt(args, { exitScreen })
  } finally {
    await tearDownFailedWorkerStart({
      runtime: args.runtime,
      structuredSession: args.structuredSession,
      dispatchId: args.dispatchId,
      error: args.error
    })
  }
}

/** An agent that exited during the start's own readiness wait reports as one that never got ready,
 *  so it moves to its next fallback agent as a later exit would; null for any other failure. */
async function readExitedAgentScreen(
  args: WorkerStartFailureArgs
): Promise<{ screen: string | undefined } | null> {
  if (args.structuredSession || !isAgentExitedBeforeReady(args.error)) {
    return null
  }
  const handle = args.db.workerDispatches.getWorkerDispatch(args.dispatchId)?.agent_terminal_handle
  return {
    screen: handle ? await readWorkerStartScreen(args.runtime.parts.queries, handle) : undefined
  }
}

/** A chat agent that refused the brief with a typed failure a fallback agent can answer. */
function agentStartFailureKind(args: WorkerStartFailureArgs): string | undefined {
  const { error } = args
  if (
    !args.structuredSession ||
    !(error instanceof OrchestrationError) ||
    error.code !== 'dispatch_preamble_undelivered'
  ) {
    return undefined
  }
  const { data } = error
  const kind =
    typeof data === 'object' && data !== null && 'failureKind' in data
      ? data.failureKind
      : undefined
  return typeof kind === 'string' &&
    (kind === 'modelUnavailable' || agentFallbackFailureTrigger(kind))
    ? kind
    : undefined
}

function failedWorkerStartReceipt(
  args: WorkerStartFailureArgs,
  {
    exited,
    exitScreen
  }: { exited?: WorkerDispatchRow; exitScreen?: { screen: string | undefined } | null }
): WorkerStartReceipt {
  const hostCap = readTerminalHostCapRefusal(args.error)
  // A launch's printed output can echo its injected capability or other secrets; the receipt must never carry them.
  const reason = redactString(
    replaceDispatchCapabilities(
      (hostCap && describeTerminalHostCapRefusal(hostCap, "the worker's terminal")) ??
        formatTerminalStartFailure(args.error) ??
        readableWslDistroHoldText(errorMessage(args.error))
    ).value
  )
  const unknown = !exited && isUnknownWorkerStartOutcome(args.error)
  const worker = unknown
    ? args.db.workerDispatches.markWorkerStartUnknown(args.dispatchId, args.failedStage, reason)
    : (exited ??
      args.db.workerDispatches.failWorkerStart(
        args.dispatchId,
        args.failedStage,
        reason,
        isOperatorClosedTerminalError(args.error)
          ? { terminationReason: OPERATOR_CLOSE_EXIT_CAUSE.kind }
          : undefined
      ))
  const circuitBroken =
    !unknown &&
    args.db.dispatches.getDispatchContextById(args.dispatchId)?.status === 'circuit_broken'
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
    void args.runtime.parts.workers
      .reportUnconfirmedWorkerStart(args.dispatchId)
      .catch((error: unknown) => {
        console.warn('[orchestration] reporting an unconfirmed worker start failed', error)
      })
  } else if (!unknown && !exited && exitScreen) {
    reportNeverReadyWorkerStart(
      args.db,
      worker,
      exitScreen.screen,
      (handle, type) => args.runtime.parts.mail.notifyMessageArrived(handle, type),
      workerAgentFallbackHandOff(args.runtime)
    )
  } else if (!unknown && !exited) {
    const startFailureKind = agentStartFailureKind(args)
    reportFailedWorkerStart(
      args.db,
      worker,
      (handle, type) => args.runtime.parts.mail.notifyMessageArrived(handle, type),
      undefined,
      {
        ...(warning ? { warning } : {}),
        ...(startFailureKind
          ? { startFailureKind, agentFallback: workerAgentFallbackHandOff(args.runtime) }
          : {})
      }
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
  const residual = unknown
    ? undefined
    : args.db.workerTerminals.getWorkerTerminalResourceByOwner(args.dispatchId)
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
