// Where a sent request wakes the untaken-request sweep: kept apart from the sweep, so a send never
// loads it. A wake before the sweep has started (it loads lazily) is kept and handed to it when it
// registers, so no early request is missed.

import type { OrcaRuntimeService } from '../../../../orca-runtime'

/** A sent question or handoff turns untaken this long after it was sent. */
export const BOT_REQUEST_UNTAKEN_AFTER_MS = 15 * 60_000

type Wake = (inMs: number) => void

/** The runtime a sweep belongs to: any of its layers, so its base layers can wake it without its
 *  full type. */
export type UntakenSweepOwner = Pick<OrcaRuntimeService, 'notifyMessageArrived'>

const sweeps = new WeakMap<UntakenSweepOwner, Wake>()
/** The earliest look asked for before any sweep registered, as an absolute time. */
const early = new WeakMap<UntakenSweepOwner, number>()

/** Registers the runtime's sweep, handing it any look asked for before it started. */
export function registerUntakenBotRequestSweep(runtime: UntakenSweepOwner, wake: Wake): void {
  sweeps.set(runtime, wake)
  const at = early.get(runtime)
  early.delete(runtime)
  if (at !== undefined) {
    wake(Math.max(0, at - Date.now()))
  }
}

/** Unregisters `wake` only while it is still the runtime's sweep: a sweep stopped after a newer one
 *  started leaves the newer one in place. */
export function unregisterUntakenBotRequestSweep(runtime: UntakenSweepOwner, wake: Wake): void {
  if (sweeps.get(runtime) === wake) {
    sweeps.delete(runtime)
  }
}

/** A question or handoff just arrived in a chat's mailbox: look once it could have turned untaken. */
export function wakeUntakenBotRequestSweep(
  runtime: UntakenSweepOwner,
  // A second past the threshold, so the request's own row is due when the sweep reads it.
  inMs: number = BOT_REQUEST_UNTAKEN_AFTER_MS + 1_000
): void {
  const wake = sweeps.get(runtime)
  if (wake) {
    wake(inMs)
    return
  }
  const at = Date.now() + inMs
  const kept = early.get(runtime)
  early.set(runtime, kept === undefined ? at : Math.min(kept, at))
}
