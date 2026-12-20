// The synchronous disk call that ran longest into the stall probe's next gap, so a long gap can name it.
// Scalars hold references to existing strings; recording allocates only the transient threadCpuUsage() object.
import {
  clearMainBlockingCall,
  mainBlockingCallSlotActive,
  publishMainBlockingCall
} from './main-blocking-call-slot'

const TIME_ORIGIN = performance.timeOrigin
let recording = false
/** Calls main is nested inside; the innermost is published, and its caller again once it returns. */
const MAX_NESTED_CALLS = 8
const nestedSources: string[] = Array.from({ length: MAX_NESTED_CALLS }, () => '')
const nestedLabels: string[] = Array.from({ length: MAX_NESTED_CALLS }, () => '')
const nestedStarts: number[] = Array.from({ length: MAX_NESTED_CALLS }, () => 0)
const nestedCpuStarts: number[] = Array.from({ length: MAX_NESTED_CALLS }, () => -1)
let depth = 0
let longestSource = ''
let longestLabel = ''
let longestStartedAt = 0
let longestMs = -1
let longestOverlapMs = 0
let longestCpuMs: number | undefined
/** The next tick's due time: a call that ended before it cannot have delayed that tick. */
let countFrom = 0

export type SyncCallRecord = {
  source: string
  label: string
  /** performance.now() clock. */
  startedAtMs: number
  durationMs: number
  /** Main-thread CPU time consumed during the call, when measured. */
  cpuMs?: number
}

function readThreadCpuMs(): number {
  if (typeof process.threadCpuUsage !== 'function') {
    return -1
  }
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1_000
}

/** Only the main thread records; worker threads would keep a record nobody reads. */
export function recordSyncCallsOnThisThread(enabled: boolean): void {
  recording = enabled
}

/** enterSyncCall's result when nothing reads the call: no stall probe and no watchdog slot (workers). */
const UNTRACKED_CALL = -2
/** A descriptor call names the file its caller opened, when the caller is a path call. */
export const SYNC_CALL_FD_LABEL = 'fd'

/** Returns the start time for exitSyncCall. Always pair with exitSyncCall. */
export function enterSyncCall(source: string, label: string): number {
  if (!recording && !mainBlockingCallSlotActive()) {
    return UNTRACKED_CALL
  }
  const now = performance.now()
  // Past the stack's depth nothing is published, so unwinding always restores what was shown.
  if (depth < MAX_NESTED_CALLS) {
    const caller = depth - 1
    const shown =
      label === SYNC_CALL_FD_LABEL && caller >= 0 && isPathSource(nestedSources[caller])
        ? nestedLabels[caller]
        : label
    // Wall clock from one monotonic read: the watchdog thread has its own performance origin.
    const startedAt = TIME_ORIGIN + now
    nestedSources[depth] = source
    nestedLabels[depth] = shown
    nestedStarts[depth] = startedAt
    nestedCpuStarts[depth] = recording ? readThreadCpuMs() : -1
    publishMainBlockingCall(source, shown, startedAt, isPathSource(source))
  }
  depth += 1
  return now
}

export function exitSyncCall(startedAt: number, source: string, label: string): void {
  if (startedAt === UNTRACKED_CALL) {
    return
  }
  depth -= 1
  const startCpuMs = depth >= 0 && depth < MAX_NESTED_CALLS ? nestedCpuStarts[depth] : -1
  if (depth === 0) {
    clearMainBlockingCall()
  } else if (depth < MAX_NESTED_CALLS) {
    const caller = depth - 1
    const callerSource = nestedSources[caller]
    publishMainBlockingCall(
      callerSource,
      nestedLabels[caller],
      nestedStarts[caller],
      isPathSource(callerSource)
    )
  }
  if (recording) {
    const endedAt = performance.now()
    const overlapMs = endedAt - Math.max(startedAt, countFrom)
    if (overlapMs > 0 && overlapMs > longestOverlapMs) {
      const endCpuMs = startCpuMs >= 0 ? readThreadCpuMs() : -1
      const cpuMs =
        startCpuMs >= 0 && endCpuMs >= 0 ? Math.max(0, endCpuMs - startCpuMs) : undefined
      recordSyncCall(source, label, startedAt, endedAt, cpuMs)
    }
  }
}

/** Ranks calls by how long they ran past the next tick's due time: only that part can delay the tick. */
export function recordSyncCall(
  source: string,
  label: string,
  startedAt: number,
  endedAt: number,
  cpuMs?: number
): void {
  const overlapMs = endedAt - Math.max(startedAt, countFrom)
  if (overlapMs > 0 && overlapMs > longestOverlapMs) {
    longestSource = source
    longestLabel = label
    longestStartedAt = startedAt
    longestMs = endedAt - startedAt
    longestOverlapMs = overlapMs
    longestCpuMs = cpuMs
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
        durationMs: longestMs,
        ...(longestCpuMs === undefined ? {} : { cpuMs: longestCpuMs })
      }
}

/** Each probe tick passes when the next tick is due; only calls that run past it can delay that tick. */
export function resetSyncCalls(nextTickDueAtMs = 0): void {
  longestMs = -1
  longestOverlapMs = 0
  longestCpuMs = undefined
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
  return source === 'fsync' || source.startsWith('fs.') || source.startsWith('child_process.')
}

export function resetSyncCallsForTests(): void {
  depth = 0
  resetSyncCalls()
  recording = false
}
