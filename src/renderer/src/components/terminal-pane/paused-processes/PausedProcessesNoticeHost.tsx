import { useEffect } from 'react'
import { refreshOpenPausedProcessesNotices } from './paused-processes-notice'

/** Finds trees paused while no window was open; a live pause and a paired host's reconnect refresh on their own. */
export function PausedProcessesNoticeHost(): null {
  useEffect(() => {
    refreshOpenPausedProcessesNotices()
    window.addEventListener('focus', refreshOpenPausedProcessesNotices)
    return () => window.removeEventListener('focus', refreshOpenPausedProcessesNotices)
  }, [])
  return null
}
