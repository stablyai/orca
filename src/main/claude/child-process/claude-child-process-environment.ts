import {
  CLAUDE_AUTH_ENV_VARS,
  applyClaudeEnvPatch
} from '../../claude-accounts/runtime-auth/environment'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'

function cloneProcessEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  return env
}

export function stripEnvKeys(
  env: Record<string, string>,
  keys: readonly string[],
  platform: NodeJS.Platform
): Record<string, string> {
  const normalizedKeys =
    platform === 'win32' ? new Set(keys.map((key) => key.toUpperCase())) : new Set(keys)
  for (const envKey of Object.keys(env)) {
    const candidate = platform === 'win32' ? envKey.toUpperCase() : envKey
    if (normalizedKeys.has(candidate)) {
      delete env[envKey]
    }
  }
  return env
}

export function stripEnvPrefixes(
  env: Record<string, string>,
  prefixes: readonly string[],
  platform: NodeJS.Platform
): Record<string, string> {
  const normalizedPrefixes =
    platform === 'win32' ? prefixes.map((prefix) => prefix.toUpperCase()) : prefixes
  for (const envKey of Object.keys(env)) {
    const candidate = platform === 'win32' ? envKey.toUpperCase() : envKey
    if (normalizedPrefixes.some((prefix) => candidate.startsWith(prefix))) {
      delete env[envKey]
    }
  }
  return env
}

export function buildClaudeChildProcessEnv(
  configuredEnv: Record<string, string> = {},
  options: {
    inheritedEnv?: NodeJS.ProcessEnv
    envToDelete?: readonly string[]
    envPrefixesToDelete?: readonly string[]
    platform?: NodeJS.Platform
  } = {}
): Record<string, string> {
  const inheritedEnv = options.inheritedEnv ?? process.env
  const platform = options.platform ?? process.platform
  const env = applyClaudeEnvPatch(
    cloneProcessEnv(inheritedEnv),
    {},
    {
      stripAuthEnv: true,
      platform
    }
  )
  if (platform === 'win32') {
    const authKeys = new Set(CLAUDE_AUTH_ENV_VARS.map((key) => key.toUpperCase()))
    for (const [key, value] of Object.entries(env)) {
      const normalized = key.toUpperCase()
      if (
        authKeys.has(normalized) ||
        (normalized === 'ANTHROPIC_CUSTOM_HEADERS' &&
          /authorization|x-api-key|api-key|bearer/i.test(value))
      ) {
        delete env[key]
      }
    }
  }
  // Only the launch names a chat's scratch folder: an inherited one belongs to another chat.
  stripEnvKeys(env, [NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV], platform)
  // Windows env names are case-insensitive, so a launch key replaces a differently cased inherited twin.
  if (platform === 'win32') {
    stripEnvKeys(
      env,
      Object.keys(configuredEnv).map((key) => key.toUpperCase()),
      platform
    )
  }
  stripInheritedAgentSessionEnv(env, { platform })
  if (options.envPrefixesToDelete && options.envPrefixesToDelete.length > 0) {
    stripEnvPrefixes(env, options.envPrefixesToDelete, platform)
  }
  const configured = { ...env, ...configuredEnv }
  if (options.envToDelete && options.envToDelete.length > 0) {
    stripEnvKeys(configured, options.envToDelete, platform)
  }
  return configured
}
