import { useRef, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import {
  getBrowserRemotelyViewedPageIds,
  getBrowserRemoteViewerSnapshot,
  hasRemoteViewerForAnyBrowserPage,
  subscribeBrowserRemoteViewerSnapshot
} from './browser-remote-viewer-store'

function getServerSnapshot(): number {
  return 0
}

function getBooleanServerSnapshot(): boolean {
  return false
}

const noopSubscribe = (): (() => void) => () => {}

export function useBrowserRemoteViewerForAny(
  browserPageIds: readonly (string | null | undefined)[]
): boolean {
  const cacheRef = useRef<{
    version: number
    ids: readonly (string | null | undefined)[]
    value: boolean
  } | null>(null)
  return useSyncExternalStore(
    browserPageIds.length > 0 ? subscribeBrowserRemoteViewerSnapshot : noopSubscribe,
    () => {
      if (browserPageIds.length === 0) {
        return false
      }
      const version = getBrowserRemoteViewerSnapshot()
      const cached = cacheRef.current
      if (cached && cached.version === version && cached.ids === browserPageIds) {
        return cached.value
      }
      const value = hasRemoteViewerForAnyBrowserPage(browserPageIds)
      cacheRef.current = { version, ids: browserPageIds, value }
      return value
    },
    getBooleanServerSnapshot
  )
}

export function useBrowserRemotelyViewedPageIds(
  browserPageIds: readonly (string | null | undefined)[]
): Set<string> {
  const storeVersion = useSyncExternalStore(
    subscribeBrowserRemoteViewerSnapshot,
    getBrowserRemoteViewerSnapshot,
    getServerSnapshot
  )
  return recomputeOn([storeVersion], () => getBrowserRemotelyViewedPageIds(browserPageIds))
}
