// The synchronous disk call that ran longest into the stall probe's next gap, so a long gap can name it.
// Scalars hold references to existing strings: recording allocates nothing.
import { clearMainBlockingCall, publishMainBlockingCall } from './main-blocking-call-slot'

const TIME_ORIGIN = performance.timeOrigin
let recording = false
/** Only the outermost call is published: it is the one the watchdog's stall started in. */
let depth = 0
let longestSource = ''
let longestLabel = ''
let longestStartedAt = 0
let longestMs = -1
let longestOverlapMs = 0
/** The next tick's due time: a call that ended before it cannot have delayed that tick. */
let countFrom = 0

export type SyncCallRecord = {
  source: string
  label: string
  /** performance.now() clock. */
  startedAtMs: number
  durationMs: number
}

/** Only the main thread records; worker threads would keep a record nobody reads. */
export function recordSyncCallsOnThisThread(enabled: boolean): void {
  recording = enabled
}

/** Returns the start time for exitSyncCall; -1 when not recording. Always pair with exitSyncCall. */
export function enterSyncCall(source: string, label: string): number {
  const now = performance.now()
  if (depth++ === 0) {
    // Wall clock from one monotonic read: the watchdog thread has its own performance origin.
    publishMainBlockingCall(source, label, TIME_ORIGIN + now)
  }
  return recording ? now : -1
}

export function exitSyncCall(startedAt: number, source: string, label: string): void {
  if (--depth === 0) {
    clearMainBlockingCall()
  }
  if (startedAt >= 0) {
    recordSyncCall(source, label, startedAt, performance.now())
  }
}

/** Ranks calls by how long they ran past the next tick's due time: only that part can delay the tick. */
export function recordSyncCall(
  source: string,
  label: string,
  startedAt: number,
  endedAt: number
): void {
  const overlapMs = endedAt - Math.max(startedAt, countFrom)
  if (overlapMs > 0 && overlapMs > longestOverlapMs) {
    longestSource = source
    longestLabel = label
    longestStartedAt = startedAt
    longestMs = endedAt - startedAt
    longestOverlapMs = overlapMs
  }
}

/** The call that ran longest past the due time given to the last reset. */
export function longestSyncCall(): SyncCallRecord | null {
  return longestOverlapMs <= 0
    ? null
    : {
        source: longestSource,
        label: longestLabel,
        startedAtMs: longestStartedAt,
        durationMs: longestMs
      }
}

/** Each probe tick passes when the next tick is due; only calls that run past it can delay that tick. */
export function resetSyncCalls(nextTickDueAtMs = 0): void {
  longestMs = -1
  longestOverlapMs = 0
  countFrom = nextTickDueAtMs
}

/** Paths keep their last two segments, statements lose their literals: both may leave the machine. */
export function describeSyncCall(source: string, label: string, maxChars: number): string {
  const text = isPathSource(source)
    ? label.split(/[\\/]/).filter(Boolean).slice(-2).join('/')
    : label.replace(/'(?:[^']|'')*'/g, "'?'")
  return `${source}: ${text.slice(0, maxChars)}`
}

function isPathSource(source: string): boolean {
  return source === 'fsync' || source.startsWith('fs.')
}

export function resetSyncCallsForTests(): void {
  depth = 0
  resetSyncCalls()
  recording = false
}
