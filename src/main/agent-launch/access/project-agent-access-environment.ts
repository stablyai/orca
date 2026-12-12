import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'

export const CLAUDE_ACCESS_ENV_KEYS = [
  ...CLAUDE_AUTH_ENV_VARS,
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_AWS_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
] as const

export const CODEX_ACCESS_ENV_KEYS = [
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'OPENAI_FEDERATION_RULE_ID',
  'OPENAI_IDENTITY_TOKEN_FILE'
] as const

export const AGENT_IDENTITY_ENV_KEYS = [
  ...CLAUDE_ACCESS_ENV_KEYS,
  ...CODEX_ACCESS_ENV_KEYS,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV,
  'HOME',
  'USERPROFILE',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'ORCA_CODEX_HOME'
] as const

const IDENTITY_ENV_KEYS = new Set<string>(AGENT_IDENTITY_ENV_KEYS)

export function normalizeAgentAccessEnvironment(
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform = process.platform
): Readonly<NodeJS.ProcessEnv> | null {
  if (platform !== 'win32') {
    return env
  }
  const normalized: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    const canonical = key.toUpperCase()
    if (
      IDENTITY_ENV_KEYS.has(canonical) &&
      Object.hasOwn(normalized, canonical) &&
      normalized[canonical] !== value
    ) {
      return null
    }
    normalized[canonical] = value
  }
  return normalized
}
