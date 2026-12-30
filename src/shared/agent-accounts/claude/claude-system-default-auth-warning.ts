import type { ClaudeSystemDefaultSignInIssue } from '../managed-account-types'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '../../agent-usage/rate-limits/usage-sign-out'

/** The error of a read that found no Claude login. */
export const CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE = 'No subscription plan — API key billing'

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
  // A read that found no login at all also covers API keys on WSL, so it is not a sign-out. Judged by the
  // failure: a refresh replaces the status of the reading it starts from.
  if (
    args.reading &&
    args.reading.status !== 'unavailable' &&
    args.reading.error !== CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE &&
    readingNeedsSignIn(args.reading)
  ) {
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

/** What is known about the Claude CLI's login: 'missing' is no login at all rather than one that ran out,
 *  'unread' that only a usage read can tell. In WSL a missing login can also mean an API key. */
export function getClaudeCliLoginState(
  args: Parameters<typeof getClaudeSystemDefaultAuthWarning>[0] & {
    email?: string
    /** The host can't tell by itself, as on macOS, where only a read opens the Keychain. */
    needsRead?: boolean
    /** The host's reading while this login is in use. Turned-off usage names no login, but is an answer. */
    hostReading?: Pick<ProviderRateLimits, 'status'> | null
  }
): 'present' | 'expired' | 'missing' | 'unread' {
  const warning = getClaudeSystemDefaultAuthWarning(args)
  if (warning === 'expired') {
    return 'expired'
  }
  if (args.runtime === 'wsl' || args.email) {
    return 'present'
  }
  if (claudeCliLoginIsSignedOut(args)) {
    return 'missing'
  }
  const answered = args.reading || args.hostReading?.status === 'unavailable'
  return args.needsRead && !answered ? 'unread' : 'present'
}
