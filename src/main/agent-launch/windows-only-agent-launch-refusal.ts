import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { WslHostWindowsOnlyAgentError } from '../runtime/terminal/launch/wsl-host-agent-terminal-launch'

/** Coded, so the CLI prints the reason instead of an unconfirmed launch; any other error unchanged. */
export function withWindowsOnlyAgentCode(error: unknown): unknown {
  return error instanceof WslHostWindowsOnlyAgentError
    ? new OrchestrationError('agent_unconfigured', error.message)
    : error
}
