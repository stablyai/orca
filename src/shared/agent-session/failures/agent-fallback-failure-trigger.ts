// Which typed failures say the agent itself, not the work, failed: the ones a fallback agent can answer.

export type AgentFallbackFailureTrigger =
  | 'usage-limit'
  | 'sign-in'
  | 'start-failed'
  | 'crashed'
  | 'provider-unavailable'

const TRIGGERS: Readonly<Record<string, AgentFallbackFailureTrigger>> = {
  usageLimitReached: 'usage-limit',
  notSignedIn: 'sign-in',
  providerStartFailed: 'start-failed',
  cliMissing: 'start-failed',
  agentCommandNotRunnable: 'start-failed',
  runtimeNotInstalled: 'start-failed',
  providerExited: 'crashed',
  // Only after the agent's own retries: a retry still running is `providerRetrying`.
  providerUnavailable: 'provider-unavailable'
}

/** Null for every other kind: a failed tool or build, a refusal, a rejected message, a cancel. */
export function agentFallbackFailureTrigger(
  kind: string | undefined
): AgentFallbackFailureTrigger | null {
  return kind !== undefined && Object.hasOwn(TRIGGERS, kind) ? TRIGGERS[kind] : null
}
