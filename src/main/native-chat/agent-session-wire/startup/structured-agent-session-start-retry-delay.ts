import type { AgentSessionStartRetryBackoff } from './structured-agent-session-start-failure'

// Bounded bases for a verdict that asks for jittered retries; the last repeats at the cap.
const BOUNDED_JITTER_RETRY_BASE_MS = [200, 500, 1_000, 2_000] as const
const BOUNDED_JITTER_RETRY_SPREAD = 0.25

/** The original retry keeps 100ms·2ⁿ; a bounded-jitter verdict waits around its capped base ±25%. */
export function structuredAgentSessionStartRetryDelayMs(
  backoff: AgentSessionStartRetryBackoff | undefined,
  attempt: number,
  random: () => number = Math.random
): number {
  if (backoff !== 'bounded-jitter') {
    return 100 * 2 ** attempt
  }
  const base =
    BOUNDED_JITTER_RETRY_BASE_MS[Math.min(attempt, BOUNDED_JITTER_RETRY_BASE_MS.length - 1)]!
  const spread = base * BOUNDED_JITTER_RETRY_SPREAD
  return Math.round(base - spread + random() * 2 * spread)
}
