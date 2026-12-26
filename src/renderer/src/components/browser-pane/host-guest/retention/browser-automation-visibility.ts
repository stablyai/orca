import { useRef, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import {
  getBrowserAutomationVisibilitySnapshot,
  getBrowserAutomationVisiblePageIds,
  isBrowserAutomationVisible,
  subscribeBrowserAutomationVisibilitySnapshot
} from '@/store/slices/browser/pages/browser-automation-visibility-store'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

function getServerSnapshot(): number {
  return 0
}

function getBooleanServerSnapshot(): boolean {
  return false
}

export function useBrowserAutomationVisibilityForAny(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const cacheRef = useRef<{
    version: number
    ids: readonly (string | null | undefined)[]
    value: boolean
  } | null>(null)
  return useSyncExternalStore(
    browserPageIds.length > 0 ? subscribeBrowserAutomationVisibilitySnapshot : subscribeToNothing,
    () => {
      if (browserPageIds.length === 0) {
        return false
      }
      const version = getBrowserAutomationVisibilitySnapshot()
      const cached = cacheRef.current
      if (cached && cached.version === version && cached.ids === browserPageIds) {
        return cached.value
      }
      const value = browserPageIds.some((pageId) =>
        Boolean(pageId && isBrowserAutomationVisible(pageId))
      )
      cacheRef.current = { version, ids: browserPageIds, value }
      return value
    },
    getBooleanServerSnapshot
  )
}

export function useBrowserAutomationVisiblePageIds(browserPageIds: readonly string[]): Set<string> {
  const storeVersion = useSyncExternalStore(
    subscribeBrowserAutomationVisibilitySnapshot,
    getBrowserAutomationVisibilitySnapshot,
    getServerSnapshot
  )
  return recomputeOn([storeVersion], () => getBrowserAutomationVisiblePageIds(browserPageIds))
}
