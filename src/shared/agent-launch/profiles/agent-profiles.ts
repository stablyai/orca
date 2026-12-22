import { HERMES_PROFILE_NAME } from '../startup/hermes-profile'
import { normalizedOmpProfile } from '../startup/omp-profile'
import { codexProfileNameFromFileName, isCodexProfileName } from '../startup/codex-profile'

export const AGENT_PROFILE_OPTION_ID = 'profile'

export const AGENT_PROFILE_AGENTS = ['hermes', 'codex', 'omp'] as const

export type AgentProfileAgent = (typeof AGENT_PROFILE_AGENTS)[number]

export { codexProfileNameFromFileName, isCodexProfileName }

export function supportsAgentProfiles(agent: string): agent is AgentProfileAgent {
  return agent === 'hermes' || agent === 'codex' || agent === 'omp'
}

/** Agents whose native chats take a launch profile. */
export function supportsAgentProfileChat(agent: string): agent is AgentProfileAgent {
  return supportsAgentProfiles(agent)
}

/** Agents whose profile changes the model catalog their picker should list. */
export function agentProfileChangesModelCatalog(agent: string): boolean {
  return agent === 'hermes' || agent === 'omp'
}

/** A saved or launch-supplied profile for an agent whose chat can start on it. */
export function agentChatProfile(agent: string, value: unknown): string | undefined {
  if (!supportsAgentProfileChat(agent) || typeof value !== 'string') {
    return undefined
  }
  const profile = value.trim()
  return isAgentProfileName(agent, profile) ? profile : undefined
}

export function isAgentProfileName(agent: AgentProfileAgent, name: string): boolean {
  switch (agent) {
    case 'hermes':
      return HERMES_PROFILE_NAME.test(name)
    case 'codex':
      return isCodexProfileName(name)
    case 'omp':
      return name !== 'default' && normalizedOmpProfile(name) === name
  }
}

/** The flag spellings each CLI accepts; `--profile` is emitted and the short form is replaced. */
export function agentProfileFlagNames(agent: AgentProfileAgent): readonly string[] {
  return agent === 'omp' ? ['--profile'] : ['--profile', '-p']
}
