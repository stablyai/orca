import { useCallback, useEffect, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { NcaUsageSnapshot, NcaUsedAmount } from '../../../../../shared/agent-usage/nca-usage'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'

export function formatNcaAmount(value: NcaUsedAmount, locale: string, short = false): string {
  if (value.unit === 'tokens') {
    return `${short ? formatContextTokenCount(value.amount) : value.amount.toLocaleString(locale)} tokens`
  }
  const amount = value.amount.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: value.amount > 0 && value.amount < 0.01 ? 8 : 2
  })
  if (short && value.currency === 'USD') {
    return `$${amount}`
  }
  if (short && value.currency === 'CNY') {
    return `¥${amount}`
  }
  return `${amount} ${value.currency}`
}

export function ncaSummary(snapshot: NcaUsageSnapshot | undefined, locale: string): string {
  const values = snapshot?.amounts ?? []
  const first = values
    .slice(0, 2)
    .map((v) => `${v.plan} ${formatNcaAmount(v, locale, true)}`)
    .join(' · ')
  return values.length > 2 ? `${first} +${values.length - 2}` : first
}

async function readUsage(): Promise<NcaUsageSnapshot> {
  const current = await window.api.rateLimits.getNcaUsage?.().catch(() => undefined)
  return current ?? { status: 'unavailable', updatedAt: Date.now(), amounts: [] }
}

export function useNcaUsage(enabled: boolean, open: boolean) {
  const [snapshot, setSnapshot] = useState<NcaUsageSnapshot>()
  const [refreshing, setRefreshing] = useState(false)
  const generation = useRef(0)
  const invalidate = useCallback(() => {
    generation.current += 1
  }, [])
  const lastRead = useRef(0)
  const refresh = useCallback(async () => {
    if (!enabled) {
      return
    }
    const id = ++generation.current
    lastRead.current = Date.now()
    setRefreshing(true)
    const current = await readUsage()
    if (generation.current === id) {
      setSnapshot(current)
      setRefreshing(false)
    }
  }, [enabled])
  useEffect(() => {
    if (!enabled) {
      setSnapshot(undefined)
      setRefreshing(false)
      lastRead.current = 0
      return
    }
    const focus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRead.current > 10000) {
        setSnapshot(undefined)
        void refresh()
      }
    }
    const stopPolling = installWindowVisibilityInterval({
      run: () => void refresh(),
      runOnVisible: focus,
      intervalMs: 120_000
    })
    window.addEventListener('focus', focus)
    return () => {
      invalidate()
      stopPolling()
      window.removeEventListener('focus', focus)
    }
  }, [enabled, refresh, invalidate])
  useEffect(() => {
    if (open && enabled) {
      void refresh()
    }
  }, [enabled, open, refresh])
  return { snapshot, refreshing, refresh }
}
