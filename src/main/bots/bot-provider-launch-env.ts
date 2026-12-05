import { mkdir } from 'node:fs/promises'
import { withoutClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../shared/agent-accounts/claude/claude-profile-routing'
import type { BotExecutionContext } from '../../shared/bots/bot-provider-types'
import { CLAUDE_AUTH_ENV_VARS } from '../claude-accounts/runtime-auth/environment'

/** All Claude auth, endpoint, cloud-backend, gateway, and subscription-routing env vars stripped in isolated provider mode. */
export const CLAUDE_PROVIDER_CONFLICTING_ENV_VARS = [
  ...CLAUDE_AUTH_ENV_VARS,
  // Direct auth, API key helpers, OAuth, identity & session tokens
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_IDENTITY_TOKEN',
  'ANTHROPIC_IDENTITY_TOKEN_FILE',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_WORKSPACE_ID',
  'ANTHROPIC_SERVICE_ACCOUNT_ID',
  'ANTHROPIC_PROFILE',
  'CLAUDE_CODE_API_KEY_HELPER',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_LAUNCHER_RUNS_API_KEY_HELPER',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_CLIENT_ID',
  'CLAUDE_CODE_OAUTH_SCOPES',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'CLAUDE_CODE_SESSIONS_OAUTH_TOKEN',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR',
  'CLAUDE_CODE_HOST_AUTH_ENV_VAR',
  'CLAUDE_CODE_HOST_AUTH_ASK_AT_START',
  'CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH',
  'CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH',
  'CLAUDE_CODE_SDK_HAS_SESSIONS_OAUTH_REFRESH',
  'CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_HFI_BEARER_TOKEN',
  'CLAUDE_CODE_USER_DELEGATED_SESSION',
  'CLAUDE_CODE_USER_DELEGATED_SESSION_DIRECT_API',
  'CLAUDE_BRIDGE_OAUTH_TOKEN',
  'CLAUDE_BG_AUTH_SNAPSHOT_PATH',
  'CLAUDE_BG_SESSION_CREDENTIAL',
  'CLAUDE_SESSION_INGRESS_TOKEN_FILE',
  'CLAUDE_TRUSTED_DEVICE_TOKEN',
  // Config directories & Orca profile routing
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_CONFIG_DIR',
  'CLAUDE_CODE_HOST_OWNED_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV,
  // Endpoint, gateway & transport overrides
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_API_BASE_URL',
  'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_GATEWAY_HINT_HEADERS',
  'CLAUDE_CODE_HOST_GATEWAY_LINEAGE',
  'CLAUDE_LOCAL_OAUTH_API_BASE',
  'CLAUDE_LOCAL_OAUTH_APPS_BASE',
  'CLAUDE_LOCAL_OAUTH_CONSOLE_BASE',
  'CLAUDE_BRIDGE_BASE_URL',
  'CLAUDE_BRIDGE_SESSION_INGRESS_URL',
  'CLAUDE_AI_ORIGIN',
  'CLAUDE_AI_AUTHORIZE_URL',
  'CLAUDE_CODE_ENABLE_PROXY_AUTH_HELPER',
  'CLAUDE_CODE_HTTPS_PROXY',
  'CLAUDE_CODE_HTTP_PROXY',
  // 3P / Cloud provider routing, auth & endpoints (Bedrock, Vertex, Foundry, Anthropic AWS/GCP, Mantle)
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH',
  'CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH',
  'CLAUDE_CODE_SKIP_MANTLE_AUTH',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_AWS_BASE_URL',
  'ANTHROPIC_AWS_WORKSPACE_ID',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  'ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION',
  'AWS_ENDPOINT_URL_BEDROCK',
  'AWS_ENDPOINT_URL_BEDROCK_RUNTIME',
  // Host cloud credentials (prevent ambient AWS/GCP auth leakage into isolated provider bots)
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_PROFILE',
  'AWS_CONTAINER_AUTHORIZATION_TOKEN',
  'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE',
  'GOOGLE_APPLICATION_CREDENTIALS'
] as const

/** Env var prefixes stripped in isolated provider mode (except keys explicitly injected by the launch plan). */
export const CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES = [
  'CLAUDE_CODE_USE_',
  'CLAUDE_CODE_SKIP_',
  'ANTHROPIC_'
] as const

export const BOT_PROVIDER_ID_ENV = 'ORCA_BOT_PROVIDER_ID'
export const BOT_EXECUTION_RUN_ID_ENV = 'ORCA_BOT_EXECUTION_RUN_ID'
export const BOT_PROVIDER_CONFIG_VERSION_ENV = 'ORCA_BOT_PROVIDER_CONFIG_VERSION'

export type BotProviderLaunchPlan = Readonly<{
  context: BotExecutionContext
  isolatedConfigDir: string
  effectiveModel: string | null
  envToDelete: readonly string[]
  envToInject: Readonly<Record<string, string>>
}>

/** Ensures the per-bot isolated Claude config directory exists off the event loop. */
export async function ensureBotProviderIsolatedConfigDir(isolatedConfigDir: string): Promise<void> {
  await mkdir(isolatedConfigDir, { recursive: true, mode: 0o700 })
}

/** Purely computes a child process environment for a provider-backed Bot without mutating process.env or baseEnv. */
export function applyBotProviderLaunchEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  plan: BotProviderLaunchPlan,
  options: { platform?: NodeJS.Platform } = {}
): Record<string, string> {
  const platform = options.platform ?? process.platform
  const next: Record<string, string> = {}
  const stripKeys = new Set(
    plan.envToDelete.map((key) => (platform === 'win32' ? key.toUpperCase() : key))
  )
  const stripPrefixes = CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES.map((prefix) =>
    platform === 'win32' ? prefix.toUpperCase() : prefix
  )

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue
    }
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (
      stripKeys.has(normalized) ||
      stripPrefixes.some((prefix) => normalized.startsWith(prefix))
    ) {
      continue
    }
    next[key] = value
  }

  for (const [key, value] of Object.entries(plan.envToInject)) {
    next[key] = value
  }

  return withoutClaudeChatEntrypoint(next, platform)
}
