// Where a sent request wakes the untaken-request sweep: kept apart from the sweep, so a send never
// loads it, and a runtime whose sweep never started wakes nothing.

/** A sent question or handoff turns untaken this long after it was sent. */
export const BOT_REQUEST_UNTAKEN_AFTER_MS = 15 * 60_000

// Keyed by the runtime object, so the runtime's base layers can wake it without its full type.
const sweeps = new WeakMap<object, (inMs: number) => void>()

export function registerUntakenBotRequestSweep(
  runtime: object,
  wake: ((inMs: number) => void) | null
): void {
  if (wake) {
    sweeps.set(runtime, wake)
  } else {
    sweeps.delete(runtime)
  }
}

/** A question or handoff just arrived in a chat's mailbox: look once it could have turned untaken. */
export function wakeUntakenBotRequestSweep(runtime: object): void {
  // A second past the threshold, so the request's own row is due when the sweep reads it.
  sweeps.get(runtime)?.(BOT_REQUEST_UNTAKEN_AFTER_MS + 1_000)
}
