import { useMemo, useSyncExternalStore } from 'react'

// Today's local midnight and the zone it is in, as a string so an unchanged day never re-renders. Two zones
// can share today's midnight and still put older times on different days.
function localDay(): string {
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return `${midnight} ${new Intl.DateTimeFormat().resolvedOptions().timeZone}`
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

/** Today's local midnight; a new Date after midnight, sleep over it, or a time-zone change. */
export function useLocalDay(): Date {
  const day = useSyncExternalStore(subscribe, localDay)
  return useMemo(() => new Date(Number.parseInt(day, 10)), [day])
}
