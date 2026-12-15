export const CLAUDE_SIGN_IN_FAILED_MESSAGE = 'Claude sign-in failed. Please try again.'
// Why: the renderer matches this exact text to offer Sign in for the account a switch tried.
export const CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE =
  'Sign in to this Claude account again before selecting it.'
// Why: the renderer matches this exact text to show its localized copy.
export const CLAUDE_CLI_NOT_FOUND_MESSAGE =
  'Claude Code CLI not found. Install Claude Code and make sure `claude` is on your PATH (restart Orca if you just installed it), then try again.'
// Why: the renderer matches this exact text to show its localized copy.
export const CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE = 'Claude sign-in was closed before it finished.'

/** Whether Orca can catch the sign-in link: Claude's own host runs a POSIX shell for BROWSER. */
export function canCopyClaudeSignInLink(
  hostIsWindows: boolean,
  runtime: 'host' | 'wsl' | undefined
): boolean {
  // Why: Claude spawns BROWSER without a shell, and Windows has no sh script to point it at.
  return runtime === 'wsl' || !hostIsWindows
}
