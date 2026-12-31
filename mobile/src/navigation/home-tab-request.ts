import { useCallback, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { useRouteHandoff } from './route-handoff'

/** The tab Home is asked to show by a screen that goes back to it; `at` tells one request from the next. */
export type HomeTabRequest = { tab: string; at: number }

let latest: HomeTabRequest | null = null
const listeners = createListenerSet()

export function askHomeTab(tab: string): void {
  latest = { tab, at: Date.now() }
  listeners.notify()
}

/** Home shows it, so it is not asked again; without `at`, whichever it was. */
export function endHomeTabRequest(at = latest?.at): void {
  if (latest && latest.at === at) {
    latest = null
    listeners.notify()
  }
}

export function useHomeTabRequest(): HomeTabRequest | null {
  return useSyncExternalStore(listeners.subscribe, () => latest)
}

/** Goes back to Home, on this tab. */
export function useOpenHomeTab(): (tab: string) => void {
  const router = useRouteHandoff()
  return useCallback(
    (tab) => {
      askHomeTab(tab)
      router.dismissTo('/')
    },
    [router]
  )
}
