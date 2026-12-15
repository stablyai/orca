import { useMemo, useSyncExternalStore } from 'react'

// Year, month and date in the zone the machine is in now; a string so an unchanged day never re-renders.
function localDayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`
}

// A timer to the next local midnight, and a fresh read whenever the window shows again or takes focus,
// which also catches a sleep across midnight and a time-zone change.
function subscribe(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (): void => {
    clearTimeout(timer)
    const now = new Date()
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    timer = setTimeout(wake, midnight.getTime() - now.getTime() + 250)
  }
  const wake = (): void => {
    onChange()
    arm()
  }
  arm()
  window.addEventListener('focus', wake)
  document.addEventListener('visibilitychange', wake)
  return () => {
    clearTimeout(timer)
    window.removeEventListener('focus', wake)
    document.removeEventListener('visibilitychange', wake)
  }
}

/** Today's local midnight, kept current across midnight, sleep and time-zone changes. */
export function useLocalDay(): Date {
  const key = useSyncExternalStore(subscribe, localDayKey)
  return useMemo(() => {
    const [year, month, date] = key.split('-').map(Number)
    return new Date(year!, month!, date!)
  }, [key])
}
