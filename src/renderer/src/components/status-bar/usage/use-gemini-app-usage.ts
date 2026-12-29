import { useMemo, useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { GeminiAppUsage } from '#shared/agent-usage/gemini-app-usage'

export function canWatchGeminiAppUsage(): boolean {
  return (
    typeof window !== 'undefined' &&
    !isWebClientLocation() &&
    Boolean(window.api?.rateLimits?.watchGeminiApp)
  )
}

function createSubscription(enabled: boolean) {
  let value: GeminiAppUsage | null = enabled ? { status: 'loading' } : null
  return {
    snapshot: () => value,
    subscribe(notify: () => void) {
      if (!enabled || !window.api.rateLimits.watchGeminiApp) {
        return () => {}
      }
      return window.api.rateLimits.watchGeminiApp((usage) => {
        value = usage
        notify()
      })
    }
  }
}

export function useGeminiAppUsage(visible: boolean): GeminiAppUsage | null {
  const enabled = visible && canWatchGeminiAppUsage()
  const subscription = useMemo(() => createSubscription(enabled), [enabled])
  return useSyncExternalStore(subscription.subscribe, subscription.snapshot)
}
