import { useEffect } from 'react'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { startCalendarReminderWatcher } from './calendar-reminder-scheduler'

/**
 * Background local-only reminder watcher mounted only when Calendar & To-Do is saved as enabled in the main window.
 * Uses a single precise next-due timeout (zero polling, zero LLM tokens) and cleans up on unmount.
 */
export function CalendarReminderHost(): null {
  useEffect(() => {
    if (!isMainWindow()) {
      return
    }
    return startCalendarReminderWatcher()
  }, [])
  return null
}
