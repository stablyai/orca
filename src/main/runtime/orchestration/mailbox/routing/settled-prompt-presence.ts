import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  requiresVerifiedForegroundAgent
} from '../../../../../shared/agent-status/process/agent-process-recognition'
import type { RuntimeTerminalAgentPresenceOptions } from '../../../terminal/query/runtime-terminal-agent-presence'

export function settledPromptPresenceOptions(
  agent: TerminalAgent | undefined,
  foregroundProcess: string | null,
  onObservedAgent: (agent: TerminalAgent) => void
): RuntimeTerminalAgentPresenceOptions {
  const proof =
    agent && GENERIC_PROCESS_NAME_AGENTS.has(agent) && !requiresVerifiedForegroundAgent(agent)
      ? null
      : foregroundProcess
  return { retryForegroundWrappers: false, foregroundProcess: proof, onObservedAgent }
}
