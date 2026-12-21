/** The pane's path to the which-account file the `claude` shell function re-reads on every launch. */
export const CLAUDE_PROFILE_POINTER_ENV = 'ORCA_CLAUDE_PROFILE_POINTER'

/** Set beside every CLAUDE_CONFIG_DIR Orca injects, so its own value never reads as the user's. */
export const CLAUDE_INJECTED_CONFIG_DIR_ENV = 'ORCA_CLAUDE_INJECTED_CONFIG_DIR'

/** The user's own CLAUDE_CONFIG_DIR an injected value replaced; System default restores it. */
export const CLAUDE_USER_CONFIG_DIR_ENV = 'ORCA_CLAUDE_USER_CONFIG_DIR'

/** Env logins Claude ranks above a config folder's own `/login`. */
export const CLAUDE_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK'
] as const

/** Words, in any case, that mark an ANTHROPIC_CUSTOM_HEADERS value as carrying a login. */
export const CLAUDE_AUTH_HEADER_WORDS = ['authorization', 'api-key', 'bearer'] as const

export function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  return !!value && new RegExp(CLAUDE_AUTH_HEADER_WORDS.join('|'), 'i').test(value)
}

/** Whether `env` signs Claude in by itself, with a login variable or a credential header. Windows
 *  reads env names in any case. */
export function carriesClaudeEnvLogin(
  env: Readonly<Record<string, string>> | undefined,
  platform: string
): boolean {
  const authNames = new Set<string>(CLAUDE_AUTH_ENV_VARS)
  return Object.entries(env ?? {}).some(([key, value]) => {
    const name = platform === 'win32' ? key.toUpperCase() : key
    return name === 'ANTHROPIC_CUSTOM_HEADERS'
      ? isAuthLikeCustomHeaders(value)
      : authNames.has(name) && value.trim() !== ''
  })
}

export const CLAUDE_PROFILE_MISSING_MESSAGE =
  "The selected Claude account's folder is missing. Sign in to it again or choose another account."

export const CLAUDE_PROFILE_SETUP_FAILED_MESSAGE =
  'The selected Claude account could not be set up. Try again or choose another account.'
