import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { isComposerOccupiedRefusal } from '../../../../../../terminal/input/occupied-agent-composer'
import type { TerminalPersonHold } from '../../../../../../terminal/input/terminal-person-hold'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import type {
  AwaitingWorkerStart,
  WorkerReadinessWaitArgs
} from './worker-start-background-readiness'

type ReusedTerminalReadiness = Pick<WorkerReadinessWaitArgs, 'agent' | 'reusesTerminal'>

/** The question or draft a person left open in a reused terminal, whatever its age; null when
 *  there is none, the launch is fresh, or its terminal is gone. */
export async function readLeftOpenHold(
  runtime: Pick<OrcaRuntimeService, 'readTerminalPersonHold'>,
  handle: string,
  readiness: Pick<ReusedTerminalReadiness, 'reusesTerminal'>
): Promise<TerminalPersonHold | null> {
  return readiness.reusesTerminal ? runtime.readTerminalPersonHold(handle).catch(() => null) : null
}

/** What only a person can clear that keeps a reused terminal's running agent from taking the brief: the
 *  screen last `shown` there, an open question or an unsent draft. Null when there is none, or its agent is gone. */
export async function readReusedTerminalPersonHold(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getTerminalAgentStatus'
    | 'getTerminalPtyIdForHandle'
    | 'readLaunchedAgentForeground'
    | 'readTerminalMailHold'
    | 'readTerminalPersonHold'
  >,
  handle: string,
  readiness: ReusedTerminalReadiness,
  shown?: RuntimeTerminalWaitBlockedReason
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  if (!readiness.reusesTerminal) {
    return null
  }
  try {
    const ptyId = runtime.getTerminalPtyIdForHandle(handle)
    const agent = await runtime.getTerminalAgentStatus(handle)
    // An exited agent's last dialog can stay on screen, so the shell in front outranks the status.
    if (
      !ptyId ||
      !agent.isRunningAgent ||
      (await runtime.readLaunchedAgentForeground(ptyId, readiness.agent ?? null)) === 'shell'
    ) {
      return null
    }
    return (
      shown ??
      (await runtime.readTerminalPersonHold(handle)) ??
      (agent.status === 'permission' || runtime.readTerminalMailHold(handle)?.kind === 'prompt'
        ? 'agent-interactive-prompt'
        : null)
    )
  } catch {
    return null
  }
}

/** A draft that appeared as the brief was handed over: nothing was typed, so the start can wait on. */
export function isRefusedOverDraft(
  readiness: Pick<ReusedTerminalReadiness, 'reusesTerminal'>,
  error: unknown
): boolean {
  return readiness.reusesTerminal && isComposerOccupiedRefusal(error)
}

/** Hands a ready worker its brief, unless it would land in what a person left open: that comes back,
 *  with the start still awaiting its agent. */
export async function handOverUnlessHeld(
  start: AwaitingWorkerStart,
  ready: RuntimeTerminalWait,
  awaiting: () => boolean
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  const { runtime, db, dispatchId, terminalHandle, readiness } = start
  const left = await readLeftOpenHold(runtime, terminalHandle, readiness)
  const hold =
    left && (await readReusedTerminalPersonHold(runtime, terminalHandle, readiness, left))
  if (hold || !awaiting()) {
    return hold
  }
  db.recordWorkerStage({ dispatchId, stage: 'agent_readiness' })
  try {
    await start.handOver(ready)
    return null
  } catch (error) {
    if (!isRefusedOverDraft(readiness, error)) {
      throw error
    }
    if (db.getWorkerDispatch(dispatchId)?.state === 'starting') {
      start.unbindTerminal()
      db.recordWorkerStage({ dispatchId, stage: WORKER_AWAITING_AGENT_STAGE })
    }
    return 'agent-unexpected-composer-text'
  }
}
