import { useCallback, useSyncExternalStore } from 'react'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { usageLimitLocalWake } from '../queue/structured-agent-session-queue-request'

const MAX_TIMEOUT_MS = 2_147_483_647

/** Whether Continue applies yet. One local wake; focus and visibility recheck a changed clock. */
// The subscription only invalidates the view; fresh wall time decides on every read.
export function useUsageLimitContinueClock(deadline: number | undefined, offsetMs = 0): boolean {
  const at = usageLimitLocalWake(deadline, offsetMs)
  const subscribe = useCallback(
    (invalidate: () => void) => {
      if (at === undefined) {
        return () => {}
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const refresh = (): void => {
        clearTimeout(timer)
        const delay = at - Date.now()
        timer = delay > 0 ? setTimeout(refresh, Math.min(delay, MAX_TIMEOUT_MS)) : undefined
        invalidate()
      }
      refresh()
      window.addEventListener('focus', refresh)
      document.addEventListener('visibilitychange', refresh)
      return () => {
        clearTimeout(timer)
        window.removeEventListener('focus', refresh)
        document.removeEventListener('visibilitychange', refresh)
      }
    },
    [at]
  )
  // The local day and zone ride along so a wake after a date or time-zone change re-renders the
  // row's formatted times, not only the eligibility flip.
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (at === undefined) {
      return 'waiting'
    }
    const now = new Date()
    const passed = now.getTime() >= at
    // The zone's name, not just today's offset: two zones can agree now and differ at the reset.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return `${passed ? 'ready' : 'waiting'}|${now.toDateString()}|${zone}`
  })
  return snapshot.startsWith('ready|')
}

const LOCAL_DAY_CLOCK_MS = 60_000

const localDayAndZone = (now: number): string =>
  `${new Date(now).toDateString()}|${Intl.DateTimeFormat().resolvedOptions().timeZone}`

/** Re-renders day-relative reset times ("Back Mon 1:13 AM" → "Back at 1:13 AM") within a minute of
 *  local midnight or a time-zone change while the window stays focused; focus and visibility alone
 *  miss both. Rides the shared, visibility-gated minute clock and re-renders only on a change. */
export function useUsageLimitLocalDay(enabled: boolean): void {
  useNowSnapshot(LOCAL_DAY_CLOCK_MS, localDayAndZone, enabled)
}
