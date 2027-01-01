import { useEffect, useState } from 'react'
import type { PluginUsageReading } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import { subscribeBackendReady } from '@/runtime/hosts/wsl/wsl-distro-running-signal'

const EMPTY: readonly PluginUsageReading[] = []

export function usePluginUsage(local: boolean): readonly PluginUsageReading[] {
  const [readings, setReadings] = useState(EMPTY)
  useEffect(() => {
    const { usageState, onUsageChanged } = window.api?.plugins ?? {}
    if (!usageState || !onUsageChanged) {
      return
    }
    let current = 0
    const refresh = () => {
      current += 1
      const request = current
      void usageState().then(
        (snapshot) => {
          if (request === current) {
            setReadings(Array.isArray(snapshot) ? snapshot : EMPTY)
          }
        },
        () => undefined
      )
    }
    const stop = onUsageChanged((snapshot) => {
      current += 1
      setReadings(Array.isArray(snapshot) ? snapshot : EMPTY)
    })
    const stopReady = subscribeBackendReady(refresh)
    refresh()
    return () => {
      current += 1
      stop()
      stopReady()
    }
  }, [])
  return local ? readings : EMPTY
}
