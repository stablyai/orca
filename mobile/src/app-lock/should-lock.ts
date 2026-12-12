/** Everything the lock decision needs; the gate owns the clock, this owns the rule. */
export type LockDecision = {
  enabled: boolean
  /** When the app last left the foreground, or null if it has not backgrounded yet. */
  backgroundedAt: number | null
  now: number
  delayMs: number
}

/**
 * Whether the app should show its lock screen now.
 * Enabling the lock is the only thing that makes it ever ask; the delay is how long the app may
 * sit in the background before it does.
 */
export function shouldLock({ enabled, backgroundedAt, now, delayMs }: LockDecision): boolean {
  if (!enabled || backgroundedAt === null) {
    return false
  }
  // A clock that moved backwards mid-background would otherwise read as "just left" and skip the lock.
  return now < backgroundedAt || now - backgroundedAt >= delayMs
}
