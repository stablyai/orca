import { useRef, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import type { RuntimeTerminalDriverState } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  getBrowserDriverSnapshot,
  getBrowserMobileDrivenPageIds,
  getDriverForBrowserPage,
  hasMobileDriverForAnyBrowserPage,
  IDLE_BROWSER_DRIVER,
  subscribeBrowserDriverSnapshot
} from './browser-mobile-driver-store'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

function getServerSnapshot(): number {
  return 0
}

function getBooleanServerSnapshot(): boolean {
  return false
}

export function useBrowserDriverForPage(
  browserPageId: string | null | undefined
): RuntimeTerminalDriverState {
  const storeVersion = useSyncExternalStore(
    subscribeBrowserDriverSnapshot,
    getBrowserDriverSnapshot,
    getServerSnapshot
  )
  return recomputeOn([storeVersion], () =>
    browserPageId ? getDriverForBrowserPage(browserPageId) : IDLE_BROWSER_DRIVER
  )
}

export function useBrowserMobileDriverForAny(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const cacheRef = useRef<{
    version: number
    ids: readonly (string | null | undefined)[]
    value: boolean
  } | null>(null)
  return useSyncExternalStore(
    browserPageIds.length > 0 ? subscribeBrowserDriverSnapshot : subscribeToNothing,
    () => {
      if (browserPageIds.length === 0) {
        return false
      }
      const version = getBrowserDriverSnapshot()
      const cached = cacheRef.current
      if (cached && cached.version === version && cached.ids === browserPageIds) {
        return cached.value
      }
      const value = hasMobileDriverForAnyBrowserPage(browserPageIds)
      cacheRef.current = { version, ids: browserPageIds, value }
      return value
    },
    getBooleanServerSnapshot
  )
}

export function useBrowserMobileDrivenPageIds(
  browserPageIds: readonly (string | null | undefined)[]
): Set<string> {
  const storeVersion = useSyncExternalStore(
    subscribeBrowserDriverSnapshot,
    getBrowserDriverSnapshot,
    getServerSnapshot
  )
  return recomputeOn([storeVersion], () => getBrowserMobileDrivenPageIds(browserPageIds))
}
