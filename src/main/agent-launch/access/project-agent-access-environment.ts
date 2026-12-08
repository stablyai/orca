import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'

const IDENTITY_ENV_KEYS = new Set([
  ...CLAUDE_AUTH_ENV_VARS,
  'OPENAI_API_KEY',
  'CODEX_HOME',
  'HOME',
  'USERPROFILE',
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_AWS_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
])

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
