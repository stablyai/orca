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

export type ClaudeEnvPatch = {
  [CLAUDE_PROFILE_POINTER_ENV]?: string
  [CLAUDE_INJECTED_CONFIG_DIR_ENV]?: string
  [CLAUDE_USER_CONFIG_DIR_ENV]?: string
  CLAUDE_CONFIG_DIR?: string
  ANTHROPIC_CUSTOM_HEADERS?: string
}

/** Settings that send Claude to a gateway or cloud provider, whose credentials the shell supplies. */
export const CLAUDE_PROVIDER_ROUTING_ENV_VARS = [
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY'
] as const

type ClaudeEnvPatchOptions = {
  stripAuthEnv?: boolean
  /** The user's Orca agent env, whose auth outranks a managed account's login. */
  explicitEnv?: Readonly<Record<string, string>>
  platform?: NodeJS.Platform
}

export function applyClaudeEnvPatch(
  baseEnv: Record<string, string>,
  patch: ClaudeEnvPatch,
  options?: ClaudeEnvPatchOptions
): Record<string, string>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: ClaudeEnvPatchOptions
): Record<string, string | undefined>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: ClaudeEnvPatchOptions
): Record<string, string | undefined> {
  const platform = options?.platform ?? process.platform
  if (options?.stripAuthEnv) {
    deleteClaudeAuthEnv(baseEnv, platform)
  } else if (patch[CLAUDE_INJECTED_CONFIG_DIR_ENV]) {
    dropInheritedClaudeAuth(baseEnv, options?.explicitEnv, platform)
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

/** A managed account's launch: inherited shell credentials would outrank its login, unless the env
 *  routes Claude to a gateway or cloud provider that needs them. */
export function dropInheritedClaudeAuth(
  env: Record<string, string | undefined>,
  explicitEnv: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform
): void {
  const readBase = envReader(env, platform)
  if (!CLAUDE_PROVIDER_ROUTING_ENV_VARS.some((key) => readBase(key)?.trim())) {
    const readExplicit = envReader(explicitEnv ?? {}, platform)
    deleteClaudeAuthEnv(env, platform, (key) => readExplicit(key) !== undefined)
  }
}

function deleteClaudeAuthEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  keep: (key: string) => boolean = () => false
): void {
  for (const key of Object.keys(env)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (
      (CLAUDE_AUTH_ENV_VARS.some((authKey) => authKey === normalized) ||
        (normalized === 'ANTHROPIC_CUSTOM_HEADERS' && isAuthLikeCustomHeaders(env[key]))) &&
      !keep(normalized)
    ) {
      delete env[key]
    }
  }
}

/** Reads by name; Windows names are case-insensitive, so lookups take upper case there. */
function envReader(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): (name: string) => string | undefined {
  if (platform !== 'win32') {
    return (name) => env[name]
  }
  const upper = new Map(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]))
  return (name) => upper.get(name)
}

function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return /authorization|x-api-key|api-key|bearer/i.test(value)
}
