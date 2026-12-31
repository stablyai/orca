import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getAgentResumeArgv } from '#shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { WslMovePaneFacts } from './wsl-move-terminal-gate'

/** The pane's newest agent, from its hook rows. */
export function agentFacts(
  rows: readonly AgentStatusIpcPayload[],
  foregroundAgent: string | null,
  isOnWindows: boolean
): WslMovePaneFacts['agent'] | undefined {
  const current = rows
    .filter((row) => !row.providerSessionOnly)
    .reduce<AgentStatusIpcPayload | undefined>(
      (latest, row) => (!latest || row.receivedAt > latest.receivedAt ? row : latest),
      undefined
    )
  if (!current) {
    return undefined
  }
  const { agentType, providerSession } = current
  // A Windows agent's session stays on Windows, where the host can't resume it.
  const resumable =
    !isOnWindows &&
    isResumableTuiAgent(agentType) &&
    providerSession !== undefined &&
    getAgentResumeArgv(agentType, providerSession) !== null
  return {
    state: current.state,
    resumable,
    ownsForeground: agentType !== undefined && foregroundAgent === agentType
  }
}
