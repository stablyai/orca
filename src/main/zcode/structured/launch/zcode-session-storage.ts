import { isAbsolute, join } from 'node:path'
import {
  agentSessionAccountHome,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { ZCODE_STRUCTURED_AGENT } from './zcode-structured-agent-definition'

export function zcodeDatabaseOverride(env: NodeJS.ProcessEnv): string | undefined {
  return (
    readEnvironmentVariable(env, 'ZCODE_SESSION_DB_PATH')?.trim() ||
    readEnvironmentVariable(env, 'ZCODE_SESSION_DB')?.trim() ||
    undefined
  )
}

export function zcodeStorageHome(path: string, database = join(path, 'cli', 'db', 'db.sqlite')) {
  if (!isAbsolute(path) || !isAbsolute(database)) {
    throw new Error('ZCode storage and session database paths must be absolute.')
  }
  return { ...agentSessionAccountHome(ZCODE_STRUCTURED_AGENT, path), zcodeSessionDbPath: database }
}

export function zcodeSessionStorage(accountHome: AgentSessionAccountHome, env: NodeJS.ProcessEnv) {
  const home = requireLegacyAgentSessionAccountHome(accountHome)
  const binding = zcodeStorageHome(home.path, home.zcodeSessionDbPath ?? zcodeDatabaseOverride(env))
  return { ZCODE_STORAGE_DIR: binding.path, ZCODE_SESSION_DB_PATH: binding.zcodeSessionDbPath }
}
