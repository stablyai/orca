import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getResetCountdownNextTickDelay } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { usageAfterReset } from '../../../../../shared/agent-usage/display/usage-after-reset'
import { registerStaleDocumentVisibilityRecovery } from '@/lib/window-activity/stale-document-visibility'
import { isUsageLimitResetToday } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

// Why: a timer pauses during sleep and ignores clock changes, so the time is reread each minute.
const MAX_RECHECK_MS = 60_000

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

// Why: with every reset passed no minute timer runs, so a corrected computer clock is noticed here.
function onWindowFocusOrWake(recheck: () => void): () => void {
  window.addEventListener('focus', recheck)
  const stopWake = registerStaleDocumentVisibilityRecovery(recheck)
  return () => {
    window.removeEventListener('focus', recheck)
    stopWake()
  }
}

/** Whether some reset has passed at only one of the two times, in either direction. */
function resetPassedBetween(times: readonly number[], a: number, b: number): boolean {
  return times.some((resetAt) => resetAt <= a !== resetAt <= b)
}

/** A passed reset is labeled with its time alone only on its own day, so labels also change at midnight. */
function resetLabelsDiffer(times: readonly number[], a: number, b: number): boolean {
  return resetPassedBetween(times, a, b) || (times.length > 0 && !isUsageLimitResetToday(a, b))
}

function msUntilNextLocalDay(now: number): number {
  return new Date(now).setHours(24, 0, 0, 0) - now
}

/** Why every render: a new reading can keep its reset times, and no minute timer notices a corrected clock. */
function useRecheckOnRender(
  isStale: (now: number) => boolean,
  setNow: (now: number) => void,
  enabled = true
): void {
  useLayoutEffect(() => {
    const now = Date.now()
    if (enabled && !document.hidden && isStale(now)) {
      setNow(now)
    }
  })
}

/** Advance now at the soonest resetsAt label boundary, then once a day after the last reset;
 *  pauses while disabled or document is hidden.
 *  `tickAfterLastReset` keeps a minute tick for surfaces that also show ages such as "Updated 5m ago". */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true,
  tickAfterLastReset = false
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

  useRecheckOnRender((now) => resetLabelsDiffer(times, scheduledNow, now), setScheduledNow, enabled)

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
      const delayMs =
        getResetCountdownNextTickDelay(now, times) ??
        (tickAfterLastReset ? MAX_RECHECK_MS : msUntilNextLocalDay(now))
      timeout = window.setTimeout(() => setScheduledNow(Date.now()), delayMs)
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
    const recheck = (): void => {
      const now = Date.now()
      if (!isHidden() && resetLabelsDiffer(times, scheduledNow, now)) {
        setScheduledNow(now)
      }
    }
    const doc = typeof document === 'undefined' ? null : document
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    const stopRecheck = onWindowFocusOrWake(recheck)
    return () => {
      if (timeout !== null) {
        window.clearTimeout(timeout)
      }
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
      stopRecheck()
    }
  }, [enabled, scheduledNow, tickAfterLastReset, times])

  return scheduledNow
}

/** Advance now only when a reset passes, for surfaces that show no countdown. */
export function useResetExpiryClock(resetTimes: readonly (number | null | undefined)[]): number {
  const [expiryNow, setExpiryNow] = useState(() => Date.now())
  const key = useMemo(() => resetTimesKey(resetTimes), [resetTimes])
  const times = useMemo(() => parseResetTimesKey(key), [key])
  useRecheckOnRender((now) => resetPassedBetween(times, expiryNow, now), setExpiryNow)
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one timer that wake() re-arms.
  useLayoutEffect(() => {
    if (times.length === 0) {
      return
    }
    let timeout: number | undefined
    const wake = (): void => {
      window.clearTimeout(timeout)
      if (document.hidden) {
        return
      }
      const now = Date.now()
      // Both ways, so a corrected computer clock brings limits back.
      if (resetPassedBetween(times, expiryNow, now)) {
        setExpiryNow(now)
        return
      }
      const next = times.find((resetAt) => resetAt > now)
      if (next === undefined) {
        return
      }
      timeout = window.setTimeout(() => wake(), Math.min(next - now, MAX_RECHECK_MS))
    }
    wake()
    document.addEventListener('visibilitychange', wake)
    const stopRecheck = onWindowFocusOrWake(wake)
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', wake)
      stopRecheck()
    }
  }, [times, expiryNow])
  return expiryNow
}

/** A reading as drawn: each limit shows 0% once its reset passes. */
export function useUsageAfterReset<T extends ProviderRateLimits | null>(
  reading: T
): { limits: T; now: number } {
  const now = useResetExpiryClock(reading ? usageResetTimes(reading) : [])
  return { limits: reading && usageAfterReset(reading, now), now }
}
