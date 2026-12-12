import {
  CLAUDE_AUTH_ENV_VARS,
  applyClaudeEnvPatch
} from '../../claude-accounts/runtime-auth/environment'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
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

export function buildClaudeChildProcessEnv(
  configuredEnv: Record<string, string> = {},
  options: {
    inheritedEnv?: NodeJS.ProcessEnv
    envToDelete?: readonly string[]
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
  // Remove inherited aliases first. A differently cased explicit replacement must survive.
  deleteEnvKeys(
    env,
    [
      NATIVE_CHAT_SCRATCH_DIR_ENV,
      LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
      ...(options.envToDelete ?? []),
      ...Object.keys(configuredEnv)
    ],
    platform
  )
  stripInheritedAgentSessionEnv(env, { platform })
  const configured = { ...env, ...configuredEnv }
  for (const key of options.envToDelete ?? []) {
    delete configured[key]
  }
  return configured
}
