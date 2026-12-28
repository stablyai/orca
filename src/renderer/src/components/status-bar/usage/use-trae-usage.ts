import { useEffect, useRef, useState } from 'react'
import type { TraeUsage } from '#shared/agent-usage/trae-usage'

const REFRESH_INTERVAL = 5 * 60_000

export function useTraeUsage(enabled: boolean) {
  const [usage, setUsage] = useState<TraeUsage>(null)
  const refresh = useRef<() => Promise<void>>(undefined)

  useEffect(() => {
    if (!enabled) {
      return
    }
    let disposed = false
    let pending: Promise<void> | undefined
    let nextRead = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read(): Promise<void> {
      clearTimeout(timer)
      const result = await window.api.rateLimits
        .readTraeUsage()
        .catch((): TraeUsage => ({ status: 'unavailable' }))
      if (disposed) {
        return
      }
      setUsage(result)
      nextRead = Date.now() + REFRESH_INTERVAL
      if (result) {
        timer = setTimeout(refreshIfVisible, REFRESH_INTERVAL)
      }
    }
    function load(): Promise<void> {
      if (!pending) {
        pending = read().finally(() => {
          pending = undefined
        })
      }
      return pending
    }
    function refreshIfVisible(): void {
      if (!document.hidden && Date.now() >= nextRead) {
        void load()
      }
    }
    refresh.current = load
    refreshIfVisible()
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshIfVisible)
      refresh.current = undefined
      setUsage(null)
    }
  }, [enabled])

  return { usage: enabled ? usage : null, refresh: () => refresh.current?.() }
}
