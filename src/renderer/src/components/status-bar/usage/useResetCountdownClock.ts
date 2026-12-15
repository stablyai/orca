import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getResetCountdownNextTickDelay } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'

// Schedule one wake just after the next label boundary, then reschedule; badge/popover stay live without per-second ticks.

const MAX_TIMEOUT_MS = 2_147_483_647
const RESET_WAKE_SLACK_MS = 50

function resetTimesKey(resetTimes: readonly (number | null | undefined)[]): string {
  return resetTimes
    .filter((resetAt): resetAt is number => resetAt != null && Number.isFinite(resetAt))
    .sort((a, b) => a - b)
    .join('|')
}

function parseResetTimesKey(key: string): number[] {
  return key.length === 0 ? [] : key.split('|').map((value) => Number(value))
}

function getNextResetExpiryDelay(now: number, resetTimes: readonly number[]): number | null {
  const next = resetTimes.find((resetAt) => resetAt > now)
  if (next === undefined) {
    return null
  }
  return Math.min(next - now + RESET_WAKE_SLACK_MS, MAX_TIMEOUT_MS)
}

function useResetClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled: boolean,
  getDelay: (now: number, times: readonly number[]) => number | null
): number {
  const [scheduledNow, setScheduledNow] = useState(() => Date.now())
  const key = useMemo(() => resetTimesKey(resetTimes), [resetTimes])
  const times = useMemo(() => parseResetTimesKey(key), [key])
  const previousRef = useRef({ key, enabled })
  // Refresh before paint when reset windows change or the clock re-enables to avoid stale labels.
  useLayoutEffect(() => {
    const previous = previousRef.current
    previousRef.current = { key, enabled }
    if (previous.key !== key || (!previous.enabled && enabled)) {
      setScheduledNow(Date.now())
    }
  }, [key, enabled])

  useEffect(() => {
    if (!enabled || times.length === 0) {
      return
    }
    const isHidden = (): boolean => typeof document !== 'undefined' && document.hidden
    let timeout: number | null = null
    const schedule = (now: number): void => {
      if (timeout !== null) {
        window.clearTimeout(timeout)
        timeout = null
      }
      if (isHidden()) {
        return
      }
      const delayMs = getDelay(now, times)
      if (delayMs !== null) {
        timeout = window.setTimeout(() => setScheduledNow(Date.now()), delayMs)
      }
    }
    schedule(scheduledNow)
    const onVisibilityChange = (): void => {
      if (isHidden()) {
        if (timeout !== null) {
          window.clearTimeout(timeout)
          timeout = null
        }
      } else {
        const nextNow = Date.now()
        setScheduledNow(nextNow)
        schedule(nextNow)
      }
    }
    const doc = typeof document === 'undefined' ? null : document
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      if (timeout !== null) {
        window.clearTimeout(timeout)
      }
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [enabled, getDelay, scheduledNow, times])

  return scheduledNow
}

/** Advance now at the soonest resetsAt label boundary; pauses while disabled or document is hidden. */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true
): number {
  return useResetClock(resetTimes, enabled, getResetCountdownNextTickDelay)
}

/** Wake once just after each future resetsAt boundary without per-minute countdown ticks. */
export function useResetExpiryClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true
): number {
  return useResetClock(resetTimes, enabled, getNextResetExpiryDelay)
}
