import { HERMES_PROFILE_NAME } from '../startup/hermes-profile'
import { normalizedOmpProfile } from '../startup/omp-profile'

export const AGENT_PROFILE_OPTION_ID = 'profile'

export const AGENT_PROFILE_AGENTS = ['hermes', 'codex', 'omp'] as const

export type AgentProfileAgent = (typeof AGENT_PROFILE_AGENTS)[number]

export const CODEX_PROFILE_FILE_SUFFIX = '.config.toml'

/** Names come from file names and land in argv and paths, so only plain names pass. */
export function isCodexProfileName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes('..') && !name.endsWith('.')
  )
}

/** The profile a `<name>.config.toml` file in a Codex home defines, or null for any other file. */
export function codexProfileNameFromFileName(fileName: string): string | null {
  if (!fileName.endsWith(CODEX_PROFILE_FILE_SUFFIX)) {
    return null
  }
  const name = fileName.slice(0, -CODEX_PROFILE_FILE_SUFFIX.length)
  return isCodexProfileName(name) ? name : null
}

export function supportsAgentProfiles(agent: string): agent is AgentProfileAgent {
  return agent === 'hermes' || agent === 'codex' || agent === 'omp'
}

/** Agents whose native chats take a launch profile; Codex chat profiles belong to #69702. */
export function supportsAgentProfileChat(agent: string): agent is 'hermes' | 'omp' {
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
