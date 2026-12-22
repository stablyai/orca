import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { SYSTEM_DEFAULT_ACCOUNT_PIN } from '../../../shared/agent-accounts/agent-account-pin'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth-types'

// Even an empty override selects a different credential store.
export function hasClaudeSecureStorageOverride(env: NodeJS.ProcessEnv | null) {
  return readEnvironmentVariable(env ?? {}, 'CLAUDE_SECURESTORAGE_CONFIG_DIR') !== undefined
}

export const CLAUDE_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK'
] as const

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
  const platform = options?.platform ?? process.platform
  if (options?.stripAuthEnv) {
    for (const key of CLAUDE_AUTH_ENV_VARS) {
      delete baseEnv[key]
    }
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

  const setPatchedKey = (key: string, value: string): void => {
    if (platform === 'win32') {
      const upper = key.toUpperCase()
      for (const existing of Object.keys(baseEnv)) {
        if (existing !== key && existing.toUpperCase() === upper) {
          delete baseEnv[existing]
        }
      }
    }
    baseEnv[key] = value
  }

  for (const key of [
    CLAUDE_PROFILE_POINTER_ENV,
    CLAUDE_INJECTED_CONFIG_DIR_ENV,
    CLAUDE_USER_CONFIG_DIR_ENV
  ] as const) {
    const value = patch[key]
    if (value) {
      setPatchedKey(key, value)
    }
  }
  if (patch.CLAUDE_CONFIG_DIR) {
    setPatchedKey('CLAUDE_CONFIG_DIR', patch.CLAUDE_CONFIG_DIR)
  }
  if (patch.ANTHROPIC_CUSTOM_HEADERS !== undefined) {
    setPatchedKey('ANTHROPIC_CUSTOM_HEADERS', patch.ANTHROPIC_CUSTOM_HEADERS)
  }

  return baseEnv
}

/** Routes a launch to its prepared account. A saved account, including one pinned through System
 *  default, drops only the inherited CLAUDE_CODE_OAUTH_TOKEN, which outranks its login; other
 *  Anthropic auth (API key, gateway, Bedrock, custom headers) stays, as in the terminal claude
 *  function. Returns the dropped keys. */
export function applyClaudeLaunchPreparation(
  env: Record<string, string | undefined>,
  preparation: Pick<ClaudeRuntimeAuthPreparation, 'envPatch' | 'provenance' | 'pinnedAccountId'>,
  platform: NodeJS.Platform = process.platform
): string[] {
  const savedPin =
    Boolean(preparation.pinnedAccountId) &&
    preparation.pinnedAccountId !== SYSTEM_DEFAULT_ACCOUNT_PIN
  const dropped =
    preparation.provenance.startsWith('profile:') || savedPin
      ? Object.keys(env).filter(
          (key) => (platform === 'win32' ? key.toUpperCase() : key) === 'CLAUDE_CODE_OAUTH_TOKEN'
        )
      : []
  for (const key of dropped) {
    delete env[key]
  }
  applyClaudeEnvPatch(env, preparation.envPatch, { platform })
  return dropped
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

export function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return /authorization|x-api-key|api-key|bearer/i.test(value)
}
