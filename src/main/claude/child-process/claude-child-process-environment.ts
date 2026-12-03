import { installedManagedAgentCommand } from '../../managed-agent-cli/managed-agent-cli-registry'
import { providerRelayRouteInstalled } from '../../provider-relay/app-provider-relays'
import { verifiedClaudeHookDrain } from '../hooks/posix-hook-drain'
import { withoutInheritedClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { withoutRejectedClaudeApiKey } from '../configuration/claude-rejected-api-key'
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

function stripEnvKeys(
  env: Record<string, string>,
  keys: readonly string[],
  platform: NodeJS.Platform
): Record<string, string> {
  for (const key of keys) {
    for (const envKey of Object.keys(env)) {
      if (envKey === key || (platform === 'win32' && envKey.toUpperCase() === key)) {
        delete env[envKey]
      }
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
  const configured = { ...env, ...configuredEnv }
  for (const key of options.envToDelete ?? []) {
    delete configured[key]
  }
  return configured
}

export async function prepareClaudeChatEnv(
  launch: {
    pathToClaudeCodeExecutable: string
    stockClaudeCommand?: boolean
    prefixArgs?: readonly string[]
    relayChatKey?: string
    env?: Record<string, string>
    envToDelete?: readonly string[]
    cwd: string
  },
  directSdkSpawn: boolean
): Promise<{ env: Record<string, string>; verifiedDrain: string | undefined }> {
  const env = await withoutRejectedClaudeApiKey(
    buildClaudeChildProcessEnv(launch.env, {
      inheritedEnv: withoutInheritedClaudeConfigDir(process.env),
      envToDelete: launch.envToDelete
    })
  )
  // A user-installed CLI (including a PATH shim) or a runner can enter a different mount namespace.
  const local =
    directSdkSpawn &&
    launch.stockClaudeCommand &&
    !launch.prefixArgs?.length &&
    (launch.relayChatKey === undefined || !providerRelayRouteInstalled()) &&
    launch.pathToClaudeCodeExecutable === installedManagedAgentCommand('claude')
  return { env, verifiedDrain: local ? await verifiedClaudeHookDrain(env, launch.cwd) : undefined }
}
