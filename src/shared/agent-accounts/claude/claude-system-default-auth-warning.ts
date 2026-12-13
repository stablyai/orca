import type { ClaudeSystemDefaultSignInIssue } from '../managed-account-types'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '../../agent-usage/rate-limits/usage-sign-out'

/** Resolve whether the shown Claude System default slot has a proven unusable login. */
export function getClaudeSystemDefaultAuthWarning(args: {
  runtime: 'host' | 'wsl'
  systemDefaultNeedsSignIn?: ClaudeSystemDefaultSignInIssue
  reading: ProviderRateLimits | null
}): ClaudeSystemDefaultSignInIssue | null {
  if (args.reading?.status === 'ok') {
    return null
  }
  // Only an explicit error reading proves sign-out; 'unavailable' skips non-subscription checks on WSL.
  if (args.reading?.status === 'error' && readingNeedsSignIn(args.reading)) {
    return 'expired'
  }
  if (args.runtime === 'host' && args.systemDefaultNeedsSignIn) {
    return args.systemDefaultNeedsSignIn
  }
  return null
}
