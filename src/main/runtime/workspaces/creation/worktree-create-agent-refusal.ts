import { OrchestrationError } from '../../orchestration/orchestration-error'
import { WslHostWindowsOnlyAgentError } from '../../terminal/launch/wsl-host-agent-terminal-launch'

/** Only the agent check before workspace creation may raise this effect-free refusal. */
export class WorktreeCreateAgentRefusedError extends OrchestrationError {}

/** Coded, so the CLI prints the reason instead of an unconfirmed launch. */
export function rethrowWorktreeCreateAgentRefusal(error: unknown): never {
  throw error instanceof WslHostWindowsOnlyAgentError
    ? new WorktreeCreateAgentRefusedError('agent_unconfigured', error.message, {
        effectsApplied: false
      })
    : error
}
