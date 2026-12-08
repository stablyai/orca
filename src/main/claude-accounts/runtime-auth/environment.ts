import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'

export const CLAUDE_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK'
] as const

/** Billing that bypasses Claude's account subscription windows. */
export const CLAUDE_NON_SUBSCRIPTION_ENV = [
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
] as const

// Why: without the gateway URL, a gateway's auth header would reach Anthropic's endpoint.
function isNonSubscriptionEnvEntry(name: string, value: unknown): boolean {
  return (
    CLAUDE_NON_SUBSCRIPTION_ENV.some((key) => key === name) ||
    (name === 'ANTHROPIC_CUSTOM_HEADERS' &&
      typeof value === 'string' &&
      isAuthLikeCustomHeaders(value))
  )
}

/** Settings `env` names, compared case-insensitively. */
export function isClaudeNonSubscriptionSetting(name: string, value: unknown): boolean {
  return isNonSubscriptionEnvEntry(name.toUpperCase(), value)
}

/** A saved account runs on its own subscription; ambient gateways and keys must not reroute it. */
export function stripClaudeNonSubscriptionEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform
): void {
  for (const key of Object.keys(env)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (isNonSubscriptionEnvEntry(normalized, env[key])) {
      delete env[key]
    }
  }
}

export type ClaudeEnvPatch = {
  [CLAUDE_PROFILE_POINTER_ENV]?: string
  [CLAUDE_INJECTED_CONFIG_DIR_ENV]?: string
  [CLAUDE_USER_CONFIG_DIR_ENV]?: string
  CLAUDE_CONFIG_DIR?: string
  ANTHROPIC_CUSTOM_HEADERS?: string
}

export function applyClaudeEnvPatch(
  baseEnv: Record<string, string>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean; platform?: NodeJS.Platform }
): Record<string, string>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean; platform?: NodeJS.Platform }
): Record<string, string | undefined>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean; platform?: NodeJS.Platform }
): Record<string, string | undefined> {
  if (options?.stripAuthEnv) {
    for (const key of CLAUDE_AUTH_ENV_VARS) {
      delete baseEnv[key]
    }
    const platform = options.platform ?? process.platform
    for (const key of Object.keys(baseEnv)) {
      const normalized = platform === 'win32' ? key.toUpperCase() : key
      if (
        (platform === 'win32' && CLAUDE_AUTH_ENV_VARS.some((authKey) => authKey === normalized)) ||
        (normalized === 'ANTHROPIC_CUSTOM_HEADERS' && isAuthLikeCustomHeaders(baseEnv[key]))
      ) {
        delete baseEnv[key]
      }
    }
  }

  if (patch[CLAUDE_INJECTED_CONFIG_DIR_ENV]) {
    stripClaudeNonSubscriptionEnv(baseEnv, options?.platform)
  }

  for (const key of [
    CLAUDE_PROFILE_POINTER_ENV,
    CLAUDE_INJECTED_CONFIG_DIR_ENV,
    CLAUDE_USER_CONFIG_DIR_ENV
  ] as const) {
    const value = patch[key]
    if (value) {
      baseEnv[key] = value
    }
  }
  if (patch.CLAUDE_CONFIG_DIR) {
    baseEnv.CLAUDE_CONFIG_DIR = patch.CLAUDE_CONFIG_DIR
  }
  if (patch.ANTHROPIC_CUSTOM_HEADERS !== undefined) {
    baseEnv.ANTHROPIC_CUSTOM_HEADERS = patch.ANTHROPIC_CUSTOM_HEADERS
  }

  return baseEnv
}

/** Missing account metadata defaults to the host runtime. */
export function isHostManagedClaudeAccount(
  accounts: readonly ClaudeManagedAccount[] | undefined,
  activeAccountId: string | null | undefined
): boolean {
  if (!activeAccountId) {
    return false
  }
  return (
    (accounts ?? []).find((account) => account.id === activeAccountId)?.managedAuthRuntime !== 'wsl'
  )
}

function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return /authorization|x-api-key|api-key|bearer/i.test(value)
}
