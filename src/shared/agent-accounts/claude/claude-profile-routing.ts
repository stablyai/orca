/** The pane's path to the which-account file the `claude` shell function re-reads on every launch. */
export const CLAUDE_PROFILE_POINTER_ENV = 'ORCA_CLAUDE_PROFILE_POINTER'

/** Set beside every CLAUDE_CONFIG_DIR Orca injects, so its own value never reads as the user's. */
export const CLAUDE_INJECTED_CONFIG_DIR_ENV = 'ORCA_CLAUDE_INJECTED_CONFIG_DIR'

/** The user's own CLAUDE_CONFIG_DIR an injected value replaced; System default restores it. */
export const CLAUDE_USER_CONFIG_DIR_ENV = 'ORCA_CLAUDE_USER_CONFIG_DIR'

export const CLAUDE_PROFILE_MISSING_MESSAGE =
  "The selected Claude account's folder is missing. Sign in to it again or choose another account."

export function claudeProfileLoginMismatchMessage(savedEmail: string, folderEmail: string): string {
  return `The selected Claude account was added as ${savedEmail}, but its folder is now signed in as ${folderEmail}. Sign in again as ${savedEmail} or choose another account.`
}

/** Not an absolute path, so every Orca claude shell function refuses to launch rather than run another login. */
export const CLAUDE_PROFILE_POINTER_LOGIN_MISMATCH = 'login-mismatch'

export const CLAUDE_PROFILE_SETUP_FAILED_MESSAGE =
  'The selected Claude account could not be set up. Try again or choose another account.'
