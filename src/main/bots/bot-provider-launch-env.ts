import { mkdir } from 'node:fs/promises'
import { withoutClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../shared/agent-accounts/claude/claude-profile-routing'
import type { BotExecutionContext } from '../../shared/bots/bot-provider-types'
import { CLAUDE_AUTH_ENV_VARS } from '../claude-accounts/runtime-auth/environment'

/** All Claude auth, endpoint, and subscription-routing env vars stripped in isolated provider mode. */
export const CLAUDE_PROVIDER_CONFLICTING_ENV_VARS = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CONFIG_DIR',
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV,
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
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

function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return /authorization|x-api-key|api-key|bearer/i.test(value)
}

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

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue
    }
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (stripKeys.has(normalized)) {
      continue
    }
    if (
      (platform === 'win32'
        ? normalized === 'ANTHROPIC_CUSTOM_HEADERS'
        : key === 'ANTHROPIC_CUSTOM_HEADERS') &&
      isAuthLikeCustomHeaders(value)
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
