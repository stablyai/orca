import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'

// Keyed by record so a replaced record drops its ask; first request wins and expires so a pane that
// never mounts cannot block the sweep from resuming its record forever.
const wakeMarks = new WeakMap<SleepingAgentSessionRecord, number>()
const WAKE_MARK_TTL_MS = 5 * 60_000

/** Marks a record whose pane was promised a wake on mount; an ownership proof for the resume sweep. */
export function markSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): void {
  if (!wakeMarks.has(record)) {
    wakeMarks.set(record, Date.now())
  }
}

/** Whether the dispatcher promised this record's pane a wake on mount - an ownership proof for the resume sweep. */
export function hasSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): boolean {
  const requestedAt = wakeMarks.get(record)
  // Why the entry stays: an expired request must keep refusing re-marks, so the sweep's fallback fork can run.
  return requestedAt !== undefined && Date.now() - requestedAt <= WAKE_MARK_TTL_MS
}

/** Consumes an active mark; an expired entry stays so re-dispatch cannot refresh the lapsed bound. */
export function takeSleepingAgentWakeMark(record: SleepingAgentSessionRecord): boolean {
  const requestedAt = wakeMarks.get(record)
  if (requestedAt === undefined || Date.now() - requestedAt > WAKE_MARK_TTL_MS) {
    return false
  }
  wakeMarks.delete(record)
  return true
}

/** Drops the mark with its revoked request so a later genuine dispatch can mark the record again. */
export function clearSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): void {
  wakeMarks.delete(record)
}
