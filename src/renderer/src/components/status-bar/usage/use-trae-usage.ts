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

    function schedule(): void {
      if (disposed) {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(refreshIfVisible, Math.max(1, nextRead - Date.now()))
    }

    async function read(): Promise<void> {
      const result = await window.api.rateLimits
        .readTraeUsage()
        .catch((): TraeUsage => ({ status: 'unavailable' }))
      if (disposed) {
        return
      }
      setUsage(result)
      nextRead = Date.now() + REFRESH_INTERVAL
      schedule()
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
      if (disposed) {
        return
      }
      if (document.hidden || Date.now() < nextRead) {
        schedule()
        return
      }
      void load()
    }

    function onVisibilityChange(): void {
      if (document.hidden) {
        schedule()
      } else {
        refreshIfVisible()
      }
    }

    refresh.current = load
    refreshIfVisible()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      refresh.current = undefined
      setUsage(null)
    }
  }, [enabled])

  return { usage: enabled ? usage : null, refresh: () => refresh.current?.() }
}
