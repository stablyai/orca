import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentProfileAgent } from '../../../shared/agent-launch/profiles/agent-profiles'
import {
  AGENT_PROFILE_OPTION_ID,
  agentChatProfile,
  supportsAgentProfileChat
} from '../../../shared/agent-launch/profiles/agent-profiles'
import type { AcpLaunchInvocationDeps } from './acp-launch-invocation'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { acpChatProfileEnvironment } from './acp-chat-profile-environment'

export function acpChatProfileDeps(
  agent: string,
  options?: Readonly<Record<string, string>>
): { chatProfile?: string } {
  const chatProfile = agentChatProfile(agent, options?.[AGENT_PROFILE_OPTION_ID])
  return chatProfile ? { chatProfile } : {}
}

export async function acpAccountLaunchEnvironment(
  spec: Pick<AcpLaunchSpec, 'agent' | 'account'>,
  accountHome: AgentSessionAccountHome,
  base: Record<string, string>,
  deps: Pick<AcpLaunchInvocationDeps, 'resolveLaunchEnv' | 'chatProfile'>
): Promise<Record<string, string>> {
  const env = spec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, deps.resolveLaunchEnv?.(spec.agent), process.platform)
  )
  if (!deps.chatProfile || !supportsAgentProfileChat(spec.agent)) {
    return env
  }
  const profileAgent: AgentProfileAgent = spec.agent
  return {
    ...env,
    ...(await acpChatProfileEnvironment(profileAgent, deps.chatProfile, env, accountHome))
  }
}
