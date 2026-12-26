import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { applyStructuredChatWorkspaceTrust } from '../../agent-launch/trust/agent-workspace-trust-spawn'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { claudeConfigDirEnvPatch } from '../../claude/structured/launch/claude-config-dir-pin'
import { resolveStructuredClaudeAccountHomePath } from '../../runtime/agent-session/environment/structured-agent-account-home'
import type {
  StructuredAgentAccountHomeRequest,
  StructuredAgentAccountHomeServices
} from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'

/** The account local Claude chats would use now; the cloud chat then stays with it. */
export async function resolveClaudeCloudAccountHome(
  { launchEnv, location, purpose, workspacePath }: StructuredAgentAccountHomeRequest,
  services: StructuredAgentAccountHomeServices
): Promise<AgentSessionAccountHome> {
  const home = await resolveStructuredClaudeAccountHomePath({
    launchEnv,
    wslDistro: null,
    ...(purpose === 'identity' ? { purpose } : {}),
    getClaudeConfigDirectory: services.getClaudeConfigDirectory
  })
  if (purpose === 'launch' && workspacePath) {
    // Claude asks about an untrusted folder before it starts a cloud session, in a terminal nobody
    // sees.
    await applyStructuredChatWorkspaceTrust('claude', {
      workspacePath: await workspacePath(),
      launchEnv: { ...launchEnv, ...claudeConfigDirEnvPatch(home, { env: launchEnv }) },
      wslDistro: null,
      settings: services.workspaceTrustSettings(),
      repoDecision: services.workspaceTrustRepoDecision(location)
    })
  }
  return agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, home)
}
