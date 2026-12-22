import {
  AGENT_PROFILE_OPTION_ID,
  agentChatProfile
} from '../../../shared/agent-launch/profiles/agent-profiles'
import {
  agentSessionAccountHomesEqual,
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveHermesActiveProfileHome } from '../../../shared/hermes/hermes-active-profile-home'

/** The Hermes profile home a chat with options.profile runs on, when it moves the stored home. */
export async function acpProfileLaunchedAccountHome(
  agent: string,
  accountHome: AgentSessionAccountHome,
  recordOptions: Readonly<Record<string, string>> | undefined,
  env: Readonly<Record<string, string>>
): Promise<AgentSessionAccountHome | null> {
  if (agent !== 'hermes' || !agentChatProfile('hermes', recordOptions?.[AGENT_PROFILE_OPTION_ID])) {
    return null
  }
  if (!isLegacyAgentSessionAccountHome(accountHome) || !env.HERMES_HOME?.trim()) {
    return null
  }
  const effectiveHome = await resolveHermesActiveProfileHome(env.HERMES_HOME.trim())
  const profileHome = { ...accountHome, path: effectiveHome }
  return agentSessionAccountHomesEqual(profileHome, accountHome) ? null : profileHome
}
