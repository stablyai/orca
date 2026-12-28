import type { ClaudeSystemDefaultSignInIssue } from '../managed-account-types'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '../../agent-usage/rate-limits/usage-sign-out'

/** Resolve whether the shown Claude System default slot has a proven unusable login. */
export function getClaudeSystemDefaultAuthWarning(args: {
  runtime: 'host' | 'wsl'
  systemDefaultNeedsSignIn?: ClaudeSystemDefaultSignInIssue
  reading: ProviderRateLimits | null
}): ClaudeSystemDefaultSignInIssue | null {
  // Host credential checks run on list/mutation and must not be masked by an earlier cached ok usage poll.
  if (args.runtime === 'host' && args.systemDefaultNeedsSignIn) {
    return args.systemDefaultNeedsSignIn
  }
  if (args.reading?.status === 'ok') {
    return null
  }
  // Only an explicit error reading proves sign-out; 'unavailable' skips non-subscription checks on WSL.
  if (args.reading?.status === 'error' && readingNeedsSignIn(args.reading)) {
    return 'expired'
  }
  return null
}

/** Whether the Claude CLI's own login is known to be unusable. Unlike the warning, it also counts a
 *  read that was skipped because no credentials were found. */
export function claudeCliLoginIsSignedOut(
  args: Parameters<typeof getClaudeSystemDefaultAuthWarning>[0]
): boolean {
  return (
    getClaudeSystemDefaultAuthWarning(args) !== null ||
    (args.reading !== null && readingNeedsSignIn(args.reading))
  )
}
