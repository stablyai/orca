import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isComposerOccupiedRefusal } from '../../../../../../terminal/input/occupied-agent-composer'
import type { TerminalPersonHold } from '../../../../../../terminal/input/terminal-person-hold'
import type { AwaitingWorkerStart } from './worker-start-background-readiness'

type ReusedTerminalStart = Pick<
  AwaitingWorkerStart,
  'runtime' | 'terminalHandle' | 'readiness' | 'reusedProcess'
>

/** The question or draft a person left open in a reused terminal, whatever its age; null when
 *  there is none, the launch is fresh, or its terminal is gone. */
export async function readLeftOpenHold({
  runtime,
  terminalHandle,
  reusedProcess
}: ReusedTerminalStart): Promise<TerminalPersonHold | null> {
  return reusedProcess
    ? runtime.parts.input.readTerminalPersonHold(terminalHandle).catch(() => null)
    : null
}

/** What only a person can clear that keeps a reused terminal's running agent from taking the brief: the
 *  screen last `shown` there, an open question or an unsent draft. Null when there is none, its agent is
 *  gone, or the terminal runs another process. */
export async function readReusedTerminalPersonHold(
  { runtime, terminalHandle, readiness, reusedProcess }: ReusedTerminalStart,
  shown?: RuntimeTerminalWaitBlockedReason
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  if (!reusedProcess) {
    return null
  }
  try {
    runtime.parts.input.assertTerminalPromptBinding(terminalHandle, reusedProcess)
    const agent = await runtime.parts.agents.getTerminalAgentStatus(terminalHandle)
    // An exited agent's last dialog can stay on screen, so the shell in front outranks the status.
    if (
      !agent.isRunningAgent ||
      (await runtime.parts.agents.readLaunchedAgentForeground(
        reusedProcess.ptyId,
        readiness.agent ?? null
      )) === 'shell'
    ) {
      return null
    }
    return (
      shown ??
      (await runtime.parts.input.readTerminalPersonHold(terminalHandle)) ??
      (agent.status === 'permission' ||
      runtime.parts.mail.readTerminalMailHold(terminalHandle)?.kind === 'prompt'
        ? 'agent-interactive-prompt'
        : null)
    )
  } catch {
    return null
  }
}

/** A draft that appeared as the brief was handed over: nothing was typed, so the start can wait on. */
export function isRefusedOverDraft(
  reusedProcess: ReusedTerminalStart['reusedProcess'],
  error: unknown
): boolean {
  return reusedProcess !== undefined && isComposerOccupiedRefusal(error)
}

/** The hold a brief typed now into a reused terminal would land in. */
export async function readHandOverHold(
  start: ReusedTerminalStart
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  const left = await readLeftOpenHold(start)
  return left && readReusedTerminalPersonHold(start, left)
}

/** Hands a ready worker its brief, unless it would land in what a person left open: that comes back,
 *  with the start still awaiting its agent. */
export async function handOverUnlessHeld(
  start: AwaitingWorkerStart,
  ready: RuntimeTerminalWait,
  awaiting: () => boolean
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  const { db, dispatchId } = start
  const hold = await readHandOverHold(start)
  if (hold || !awaiting()) {
    return hold
  }
  db.workerStages.recordWorkerStage({ dispatchId, stage: 'agent_readiness' })
  try {
    await start.handOver(ready)
    return null
  } catch (error) {
    if (!isRefusedOverDraft(start.reusedProcess, error)) {
      throw error
    }
    return 'agent-unexpected-composer-text'
  }
}
