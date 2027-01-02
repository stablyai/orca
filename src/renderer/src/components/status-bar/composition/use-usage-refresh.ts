import { useEffect, useRef, useState } from 'react'
import { runWithFinally } from '@/lib/run-with-finally'
import type { KimiBalance } from '#shared/agent-usage/kimi-api'
import { useKimiRefresh } from '../usage/use-kimi-refresh'

export function useUsageRefresh(balance: KimiBalance | null) {
  const kimiRefresh = useKimiRefresh(balance?.preferenceRevision, balance?.updatedAt)
  const running = useRef(false)
  const mountedRef = useRef(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function refreshAll(refreshProviders: () => Promise<unknown>) {
    if (running.current) {
      return
    }
    running.current = true
    setIsRefreshing(true)
    // The local balance has its own busy state and can outlast the other providers.
    void kimiRefresh.refreshShared()
    await runWithFinally(refreshProviders, () => {
      running.current = false
      if (mountedRef.current) {
        setIsRefreshing(false)
      }
    })
  }

  return { isRefreshing, kimiRefresh, refreshAll }
}
