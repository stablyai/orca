import type { AgentSessionRefusalReference } from './agent-session-wire-refusals'
import { agentSessionRefusalAgentInstallation } from './agent-session-write-failure'
import type { AgentCliInstallationProblem } from '../../agent-launch/catalog/agent-cli-installation-problem'
import { tuiAgentDisplayName } from '../../agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'

/** `host` is the reader's name for the chat's host; the host itself can only say this computer. */
export function agentCliTooOldWords(
  { agent, installedVersion, minimumVersion }: AgentCliInstallationProblem,
  say: AgentSessionFailureSay,
  host = 'this computer'
): string {
  return say('cliTooOld', {
    agent: tuiAgentDisplayName(agent) ?? agent,
    host,
    installedVersion,
    minimumVersion
  })
}

/** A refusal's installation sentence; a refusal saved before `agentInstallation` is Codex's. */
export function agentCliInstallationFailureWords(
  refusal: AgentSessionRefusalReference | undefined,
  say: AgentSessionFailureSay,
  host?: string
): string | null {
  const agentInstallation = agentSessionRefusalAgentInstallation(refusal)
  if (agentInstallation) {
    return agentCliTooOldWords(agentInstallation, say, host)
  }
  const codexInstallation =
    refusal?.code === 'agent_session_operation_invalid' ? refusal.details?.codexInstallation : null
  if (!codexInstallation) {
    return null
  }
  const { installedVersion, minimumVersion } = codexInstallation
  return installedVersion === null
    ? say('cliMissing', { agent: 'Codex' })
    : agentCliTooOldWords({ agent: 'codex', installedVersion, minimumVersion }, say, host)
}
