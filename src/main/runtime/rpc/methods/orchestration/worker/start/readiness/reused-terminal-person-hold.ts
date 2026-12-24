import type { RuntimeTerminalWaitBlockedReason } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { WorkerReadinessWaitArgs } from './worker-start-background-readiness'

/** What only a person can clear that keeps a reused terminal's running agent from taking the brief: the
 *  screen last `shown` there, an open question or an unsent draft. Null when there is none, or its agent is gone. */
export async function readReusedTerminalPersonHold(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getTerminalAgentStatus'
    | 'getTerminalPtyIdForHandle'
    | 'readLaunchedAgentForeground'
    | 'readTerminalMailHold'
  >,
  handle: string,
  readiness: Pick<WorkerReadinessWaitArgs, 'agent' | 'reusesTerminal'>,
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
    if (shown) {
      return shown
    }
    const hold = runtime.readTerminalMailHold(handle)?.kind
    if (agent.status === 'permission' || hold === 'prompt') {
      return 'agent-interactive-prompt'
    }
    return hold === 'draft' ? 'agent-unexpected-composer-text' : null
  } catch {
    return null
  }
}
