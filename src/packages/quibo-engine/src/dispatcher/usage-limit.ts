import type { Timestamp } from '../contracts'

// The pause lives in the machine's blocked_reason, so it survives a restart and already stops claims.
const PREFIX = 'subscription usage limit until '
const UNKNOWN_RESET_MS = 60 * 60_000

export function usageLimitPause(resetsAt: Timestamp | null, now: Date): string {
  const reset = Date.parse(resetsAt ?? '')
  return (
    PREFIX +
    new Date(reset > now.getTime() ? reset : now.getTime() + UNKNOWN_RESET_MS).toISOString()
  )
}

/** The pause while it has not yet reset, or null. */
export function activeUsagePause(blockedReason: string | null, now: Date): string | null {
  return blockedReason?.startsWith(PREFIX) &&
    Date.parse(blockedReason.slice(PREFIX.length)) > now.getTime()
    ? blockedReason
    : null
}
