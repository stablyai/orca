import { useCallback, useEffect, useRef, useState } from 'react'
import { AGENT_LIST_READ_GRACE_MS } from './agent-list-model'

export function useAgentListReadGrace() {
  const [gracefullyRead, setGracefullyRead] = useState<Readonly<Record<string, number>>>({})
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const markRead = useCallback((rowKey: string) => {
    const now = Date.now()
    setGracefullyRead((prev) => ({ ...prev, [rowKey]: now }))

    const existingTimer = timersRef.current.get(rowKey)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    const timer = setTimeout(() => {
      setGracefullyRead((prev) => {
        const { [rowKey]: _, ...rest } = prev
        return rest
      })
      timersRef.current.delete(rowKey)
    }, AGENT_LIST_READ_GRACE_MS)

    timersRef.current.set(rowKey, timer)
  }, [])

  useEffect(() => {
    const timers = timersRef.current
    return () => {
      timers.forEach((timer) => clearTimeout(timer))
      timers.clear()
    }
  }, [])

  return { markRead, data: gracefullyRead }
}
