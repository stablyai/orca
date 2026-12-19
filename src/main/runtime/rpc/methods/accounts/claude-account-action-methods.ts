import { CLAUDE_RESET_GRANT_METHOD } from './claude-reset-grant-method'
import { CLAUDE_SESSION_MOVE_METHOD } from './claude-session-move-method'
import { CLAUDE_SESSION_ACCOUNT_METHOD } from './claude-session-account-method'

/** Claude actions on one account or terminal, beside the account roster's own methods. */
export const CLAUDE_ACCOUNT_ACTION_METHODS = [
  CLAUDE_RESET_GRANT_METHOD,
  CLAUDE_SESSION_MOVE_METHOD,
  CLAUDE_SESSION_ACCOUNT_METHOD
] as const
