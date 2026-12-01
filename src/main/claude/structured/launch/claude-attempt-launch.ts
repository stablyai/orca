import type { ClaudeStructuredLaunch } from './claude-structured-launch-resolution'

/** What an acquisition attempt keeps of its launch: its account and Command for failures, and
 *  the account home, cwd and session a forked command's own transcript is found under. */
export type ClaudeAttemptLaunch = Pick<
  ClaudeStructuredLaunch,
  | 'account'
  | 'pathToClaudeCodeExecutable'
  | 'configuredProgram'
  | 'prefixArgs'
  | 'claudeConfigDir'
  | 'cwd'
  | 'providerSessionId'
>
