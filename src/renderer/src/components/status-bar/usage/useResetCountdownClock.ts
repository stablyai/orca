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

/** Advance now at the soonest resetsAt label boundary; pauses while disabled or document is hidden. */
export function useResetCountdownClock(
  resetTimes: readonly (number | null | undefined)[],
  enabled = true,
  elapsed = false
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
    if (!enabled || (times.length === 0 && !elapsed)) {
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
      const resetDelay = getResetCountdownNextTickDelay(now, times)
      const delayMs = elapsed ? Math.min(resetDelay ?? 60_000, 60_000) : resetDelay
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
  }, [enabled, elapsed, scheduledNow, times])

  return scheduledNow
}

export function useUsagePanelClock(options: {
  windows: readonly { window?: { resetsAt?: number | null } | null }[]
  elapsed: boolean
}): number {
  return useResetCountdownClock(
    options.windows.map((section) => section.window?.resetsAt),
    true,
    options.elapsed
  )
}
