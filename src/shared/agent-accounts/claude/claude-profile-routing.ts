/** The pane's path to the which-account file the `claude` shell function re-reads on every launch. */
export const CLAUDE_PROFILE_POINTER_ENV = 'ORCA_CLAUDE_PROFILE_POINTER'

/** Set beside every CLAUDE_CONFIG_DIR Orca injects, so its own value never reads as the user's. */
export const CLAUDE_INJECTED_CONFIG_DIR_ENV = 'ORCA_CLAUDE_INJECTED_CONFIG_DIR'

/** The user's own CLAUDE_CONFIG_DIR an injected value replaced; System default restores it. */
export const CLAUDE_USER_CONFIG_DIR_ENV = 'ORCA_CLAUDE_USER_CONFIG_DIR'

export const CLAUDE_PROFILE_MISSING_MESSAGE =
  "The selected Claude account's folder is missing. Sign in to it again or choose another account."

export const CLAUDE_PROFILE_SETUP_FAILED_MESSAGE =
  'The selected Claude account could not be set up. Try again or choose another account.'

export const CLAUDE_BOT_ACCOUNT_UNAVAILABLE_MESSAGE =
  "This chat runs only on its own Claude account, its bot's or the one it was started on with --account, which is signed out or was removed. If it is signed out, sign in to it again. If its bot's account was removed, add it back, then set it again with `orca bot set --bot <name> --claude-account <id|email|label|none>`. If the account it was started on with --account was removed, start a new chat on another account; setting a bot's account does not change that chat."
