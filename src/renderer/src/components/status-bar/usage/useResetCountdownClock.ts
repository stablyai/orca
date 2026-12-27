import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getResetCountdownNextTickDelay } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { usageAfterReset } from '../../../../../shared/agent-usage/display/usage-after-reset'
import { registerStaleDocumentVisibilityRecovery } from '@/lib/window-activity/stale-document-visibility'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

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

// Why: with every reset passed no timer runs, so a corrected computer clock is noticed here.
function onWindowFocusOrWake(recheck: () => void): () => void {
  window.addEventListener('focus', recheck)
  const stopWake = registerStaleDocumentVisibilityRecovery(recheck)
  return () => {
    window.removeEventListener('focus', recheck)
    stopWake()
  }
}

/** Advance now at the soonest resetsAt label boundary; pauses while disabled or document is hidden. */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true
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
      const delayMs = getResetCountdownNextTickDelay(now, times)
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
    const recheckWhenIdle = (): void => {
      const now = Date.now()
      if (timeout === null && !isHidden() && times.some((resetAt) => resetAt > now)) {
        setScheduledNow(now)
      }
    }
    const doc = typeof document === 'undefined' ? null : document
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    const stopRecheck = onWindowFocusOrWake(recheckWhenIdle)
    return () => {
      if (timeout !== null) {
        window.clearTimeout(timeout)
      }
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
      stopRecheck()
    }
  }, [enabled, scheduledNow, times])

  return scheduledNow
}

// Why: a timer pauses during sleep and ignores clock changes, so the time is reread each minute.
const MAX_RECHECK_MS = 60_000

/** Advance now only when a reset passes, for surfaces that show no countdown. */
export function useResetExpiryClock(resetTimes: readonly (number | null | undefined)[]): number {
  const [expiryNow, setExpiryNow] = useState(() => Date.now())
  const key = useMemo(() => resetTimesKey(resetTimes), [resetTimes])
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one timer that wake() re-arms.
  useLayoutEffect(() => {
    const times = parseResetTimesKey(key)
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
      if (times.some((resetAt) => resetAt <= now !== resetAt <= expiryNow)) {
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
  }, [key, expiryNow])
  return expiryNow
}

/** A reading as drawn: each limit shows 0% once its reset passes. */
export function useUsageAfterReset<T extends ProviderRateLimits | null>(
  reading: T
): { limits: T; now: number } {
  const now = useResetExpiryClock(reading ? usageResetTimes(reading) : [])
  return { limits: reading && usageAfterReset(reading, now), now }
}
