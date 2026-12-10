import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getResetCountdownNextTickDelay } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'

// Schedule one wake just after the next label boundary, then reschedule; badge/popover stay live without per-second ticks.

function resetTimesKey(resetTimes: readonly (number | null | undefined)[]): string {
  return resetTimes
    .filter((resetAt): resetAt is number => resetAt != null && Number.isFinite(resetAt))
    .sort((a, b) => a - b)
    .join('|')
}

function parseResetTimesKey(key: string): number[] {
  return key.length === 0 ? [] : key.split('|').map((value) => Number(value))
}

/** Advance now at the soonest resetsAt label boundary, or a `planExtraWakes` instant; pass it into the countdown formatter. */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  planExtraWakes?: (now: number) => readonly (number | null | undefined)[]
): number {
  const [scheduledNow, setScheduledNow] = useState(() => Date.now())
  const key = useMemo(() => resetTimesKey(resetTimes), [resetTimes])
  const times = useMemo(() => parseResetTimesKey(key), [key])
  const previousKeyRef = useRef(key)
  // Key on planned instants, not planner identity: usedPercent can change while resetsAt holds.
  const extraKey = useMemo(
    () => resetTimesKey(planExtraWakes?.(scheduledNow) ?? []),
    [planExtraWakes, scheduledNow]
  )
  const extraTimes = useMemo(() => parseResetTimesKey(extraKey), [extraKey])

  // Refresh before paint when reset windows change to avoid stale intermediate labels.
  useLayoutEffect(() => {
    if (previousKeyRef.current === key) {
      return
    }
    previousKeyRef.current = key
    setScheduledNow(Date.now())
  }, [key])

  useEffect(() => {
    const tickDelayMs = getResetCountdownNextTickDelay(scheduledNow, times)
    const wakeTimes = extraTimes.filter((wakeAt) => wakeAt > scheduledNow)
    if (tickDelayMs !== null) {
      wakeTimes.push(scheduledNow + tickDelayMs)
    }
    if (wakeTimes.length === 0) {
      return
    }
    // Why: a usage refresh re-arms this between ticks, so count from now, not the last tick.
    const delayMs = Math.max(0, Math.min(...wakeTimes) - Date.now())
    const timeout = window.setTimeout(() => setScheduledNow(Date.now()), delayMs)
    return () => window.clearTimeout(timeout)
  }, [scheduledNow, times, extraTimes])

  return scheduledNow
}
