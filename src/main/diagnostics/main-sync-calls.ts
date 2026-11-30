// The synchronous disk call that ran longest into the stall probe's next gap, so a long gap can name it.
// Scalars hold references to existing strings: recording allocates nothing.
import { clearMainBlockingCall, publishMainBlockingCall } from './main-blocking-call-slot'

const TIME_ORIGIN = performance.timeOrigin
let recording = false
/** Calls main is nested inside; the innermost is published, and its caller again once it returns. */
const MAX_NESTED_CALLS = 8
const nestedSources: string[] = Array.from({ length: MAX_NESTED_CALLS }, () => '')
const nestedLabels: string[] = Array.from({ length: MAX_NESTED_CALLS }, () => '')
const nestedStarts: number[] = Array.from({ length: MAX_NESTED_CALLS }, () => 0)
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
  // Wall clock from one monotonic read: the watchdog thread has its own performance origin.
  const startedAt = TIME_ORIGIN + now
  if (depth < MAX_NESTED_CALLS) {
    nestedSources[depth] = source
    nestedLabels[depth] = label
    nestedStarts[depth] = startedAt
  }
  depth += 1
  publishMainBlockingCall(source, label, startedAt, isPathSource(source))
  return recording ? now : -1
}

export function exitSyncCall(startedAt: number, source: string, label: string): void {
  depth -= 1
  if (depth === 0) {
    clearMainBlockingCall()
  } else {
    const caller = Math.min(depth, MAX_NESTED_CALLS) - 1
    const callerSource = nestedSources[caller]
    publishMainBlockingCall(
      callerSource,
      nestedLabels[caller],
      nestedStarts[caller],
      isPathSource(callerSource)
    )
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

/**
 * File names only, and no SQL literals (VACUUM INTO, ATTACH): these reach breadcrumbs and traces.
 * A literal the slot cut short has no closing quote, so it runs to the end of the label.
 */
export function describeSyncCall(source: string, label: string, maxChars: number): string {
  const text = isPathSource(source)
    ? fileName(label)
    : label.replace(/'(?:[^']|'')*(?:'|$)/g, "'?'")
  return `${source}: ${text.slice(0, maxChars)}`
}

function fileName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}

function isPathSource(source: string): boolean {
  return source === 'fsync' || source.startsWith('fs.')
}

export function resetSyncCallsForTests(): void {
  depth = 0
  resetSyncCalls()
  recording = false
}
