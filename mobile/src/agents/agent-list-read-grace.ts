import { useCallback, useEffect, useRef, useState } from 'react'
import { AGENT_LIST_READ_GRACE_MS } from './agent-list-model'

/**
 * Tracks sessions that were unread and have been opened, keeping them visible in the Unread filter
 * for 5 minutes after being read. This gives users a grace period to finish reading before the
 * session disappears from the filtered list.
 */
export function useAgentListReadGrace() {
  const [gracefullyRead, setGracefullyRead] = useState<Readonly<Record<string, number>>>({})
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const markRead = useCallback((rowKey: string) => {
    const now = Date.now()
    setGracefullyRead((prev) => ({ ...prev, [rowKey]: now }))

    // Clear any existing timer for this row
    const existingTimer = timersRef.current.get(rowKey)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    // Set a new timer to remove from grace period after 5 minutes
    const timer = setTimeout(() => {
      setGracefullyRead((prev) => {
        const { [rowKey]: _, ...rest } = prev
        return rest
      })
      timersRef.current.delete(rowKey)
    }, AGENT_LIST_READ_GRACE_MS)

    timersRef.current.set(rowKey, timer)
  }, [])

  const clear = useCallback((rowKey: string) => {
    const timer = timersRef.current.get(rowKey)
    if (timer) {
      clearTimeout(timer)
      timersRef.current.delete(rowKey)
    }
    setGracefullyRead((prev) => {
      const { [rowKey]: _, ...rest } = prev
      return rest
    })
  }, [])

  // Cleanup all timers on unmount
  useEffect(() => {
    return () => {
      timersRef.current.forEach((timer) => clearTimeout(timer))
      timersRef.current.clear()
    }
  }, [])

  // Expose the raw data for AgentListInput and helper methods for UI
  return {
    markRead,
    clear,
    // Raw data for filtering in agent-list-model
    data: gracefullyRead
  }
}
