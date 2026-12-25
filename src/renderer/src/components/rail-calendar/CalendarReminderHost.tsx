import { useEffect } from 'react'
import { startCalendarReminderWatcher } from './calendar-reminder-scheduler'

/**
 * Background local-only reminder watcher mounted only when Calendar & To-Do is enabled.
 * Uses a single precise next-due timeout (zero polling, zero LLM tokens) and cleans up on unmount.
 */
export function CalendarReminderHost(): null {
  useEffect(() => startCalendarReminderWatcher(), [])
  return null
}
