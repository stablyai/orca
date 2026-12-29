import { readMainBlockingCall } from '../diagnostics/main-blocking-call-slot'
import { describeSyncCall } from '../diagnostics/main-sync-calls'
import {
  HANG_BLOCKING_CALL_CHARS,
  type HangBlockingCall,
  type HangObservation
} from './hang-observation-schema'
import { recentWorkerSends } from './hang-recent-worker-sends'

/**
 * Read without main's help: a main stuck in the kernel still names the call it entered. Main stamps
 * calls as its time origin plus monotonic time; measuring on the same basis keeps wall-clock
 * adjustments out of the age.
 */
export function currentHangBlockingCall(
  now: number = performance.timeOrigin + performance.now()
): HangBlockingCall | null {
  const current = readMainBlockingCall()
  if (!current) {
    return null
  }
  return {
    call: describeSyncCall(current.source, current.label, HANG_BLOCKING_CALL_CHARS).slice(
      0,
      HANG_BLOCKING_CALL_CHARS
    ),
    ageMs: Math.max(0, now - current.startedAt)
  }
}

/** A stall found after it ended has no current call: whatever main runs now is unrelated. */
export function heartbeatStallContext(
  now: number,
  live: boolean
): Pick<HangObservation, 'workerSends' | 'blockingCall'> {
  const blockingCall = live ? currentHangBlockingCall() : null
  return { workerSends: recentWorkerSends(now), ...(blockingCall ? { blockingCall } : {}) }
}
