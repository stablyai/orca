import { useEffect, useRef, useState } from 'react'
import type { TraeUsage } from '#shared/agent-usage/trae-usage'

const REFRESH_INTERVAL = 5 * 60_000

function startTraePolling(onReading: (usage: TraeUsage) => void) {
  let disposed = false
  let pending: Promise<void> | undefined
  let nextRead = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(): void {
    clearTimeout(timer)
    if (disposed || document.hidden) {
      return
    }
    const delay = nextRead - Date.now()
    if (delay > 0) {
      timer = setTimeout(schedule, delay)
    } else {
      void refresh()
    }
  }

  async function read(): Promise<void> {
    const result = await window.api.rateLimits
      .readTraeUsage()
      .catch((): TraeUsage => ({ status: 'unavailable' }))
    if (!disposed) {
      onReading(result)
      nextRead = Date.now() + REFRESH_INTERVAL
      schedule()
    }
  }

  function refresh(): Promise<void> {
    if (!pending) {
      pending = read().finally(() => {
        pending = undefined
      })
    }
    return pending
  }

  function stop(): void {
    disposed = true
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', schedule)
  }

  document.addEventListener('visibilitychange', schedule)
  schedule()
  return { refresh, stop }
}

export function useTraeUsage(enabled: boolean) {
  const [usage, setUsage] = useState<TraeUsage>(null)
  const refresh = useRef<() => Promise<void>>(undefined)

  useEffect(() => {
    if (!enabled) {
      return
    }
    const polling = startTraePolling(setUsage)
    refresh.current = polling.refresh
    return () => {
      polling.stop()
      refresh.current = undefined
      setUsage(null)
    }
  }, [enabled])

  return { usage: enabled ? usage : null, refresh: () => refresh.current?.() }
}
