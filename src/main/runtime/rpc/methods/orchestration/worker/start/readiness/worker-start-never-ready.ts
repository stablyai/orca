import { redactString } from '#shared/observability/redactor'
import { replaceDispatchCapabilities } from '../../../../../../orchestration/terminal-authority/views/worker-terminal-redaction'
import {
  formatTerminalStartFailure,
  readTerminalStartFailure
} from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  reportNeverReadyWorkerStart,
  readWorkerStartScreen
} from '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { workerAgentFallbackHandOff } from '../../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { LaunchedAgentExitedError } from '../../../../../../terminal/wait/launched-agent-exit-watch'
import { isOperatorClosedTerminalError } from '../../../../../../terminal/wait/terminal-wait-results'
import type { AwaitingWorkerStart } from './worker-start-background-readiness'

/** The agent's process ended before it was ready: its launch command returned to the shell, its PTY
 *  died, or the wait saw the terminal exit. A slow agent still running, or a pane a person closed, is none of these. */
export function agentExitedBeforeReady(
  outcome:
    | { wait: Pick<RuntimeTerminalWait, 'satisfied' | 'status' | 'blockedReason' | 'exitCause'> }
    | { error: unknown }
): boolean {
  if ('wait' in outcome) {
    return (
      !outcome.wait.satisfied &&
      !outcome.wait.blockedReason &&
      outcome.wait.status === 'exited' &&
      outcome.wait.exitCause?.kind !== 'operator_close'
    )
  }
  return (
    outcome.error instanceof LaunchedAgentExitedError ||
    readTerminalStartFailure(outcome.error) !== undefined ||
    // A wait that threw on the exit, as the wait branch reads it: a person's close is not the agent's.
    (outcome.error instanceof Error &&
      outcome.error.message === 'terminal_exited' &&
      !isOperatorClosedTerminalError(outcome.error))
  )
}

const exitedBeforeReady = new WeakSet<object>()

/** Marks a readiness failure as the launched agent's own exit, so its start fails as never-ready. */
export function markAgentExitedBeforeReady<T>(error: T): T {
  if (typeof error === 'object' && error !== null) {
    exitedBeforeReady.add(error)
  }
  return error
}

export function isAgentExitedBeforeReady(error: unknown): boolean {
  return typeof error === 'object' && error !== null && exitedBeforeReady.has(error)
}

/** The start fails once with what its screen shows; the terminal stays for a look. `unresponsive`:
 *  no screen only a person answers holds the agent, so the worker moves to its next fallback agent. */
export async function failNeverReady(
  start: AwaitingWorkerStart,
  unresponsive: boolean,
  why: string,
  error?: unknown
): Promise<void> {
  const { runtime, db, dispatchId, terminalHandle } = start
  const screen = await readWorkerStartScreen(runtime.parts.queries, terminalHandle)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker?.state !== 'starting' || worker.stage !== WORKER_AWAITING_AGENT_STAGE) {
    return
  }
  // A resumed worker may have fetched the brief during the final screen read.
  if (start.readiness.carriedPrompt?.hasFetchedBrief()) {
    await start.handOver()
    return
  }
  // The terminal stays open, so worker-release must find it as this worker's to close it.
  try {
    start.bindTerminal()
  } catch (error) {
    console.warn('[orchestration] could not bind a never-ready worker terminal', dispatchId, error)
  }
  const detail =
    error instanceof LaunchedAgentExitedError ? error.message : formatTerminalStartFailure(error)
  const reason = start.readiness.carriedPrompt
    ? `${why}.`
    : `${why}, so Orca never typed its brief.`
  const failed = db.workerDispatches.failWorkerStart(
    dispatchId,
    'agent_readiness',
    detail ? `${reason} ${redactString(replaceDispatchCapabilities(detail).value)}` : reason
  )
  reportNeverReadyWorkerStart(
    db,
    failed,
    screen,
    (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type),
    unresponsive ? workerAgentFallbackHandOff(runtime) : undefined
  )
}
