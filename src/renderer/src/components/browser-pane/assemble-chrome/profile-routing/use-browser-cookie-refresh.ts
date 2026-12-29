import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  captureCookieRefreshPairingRevision,
  cookieRefreshRouteKey,
  readBrowserCookieRefreshSource,
  runBrowserCookieRefresh,
  type BrowserCookieRefreshRoute,
  type CookieRefreshPairingRevision
} from '@/lib/browser/cookies/browser-cookie-refresh'
import {
  finishCookieRefreshActive,
  isCookieRefreshActive,
  subscribeCookieRefreshActive,
  subscribeCookieRefreshSources,
  tryStartCookieRefresh
} from '@/lib/browser/cookies/browser-cookie-refresh-events'
import { emitBrowserCookieRefreshToast } from '@/lib/browser/cookies/browser-cookie-refresh-toast'
import type { BrowserCookieRefreshSource } from '../../../../../../shared/browser/cookies/browser-cookie-refresh'

export function useIsCookieRefreshActive(route: BrowserCookieRefreshRoute): boolean {
  const key = cookieRefreshRouteKey(route)
  return useSyncExternalStore(
    subscribeCookieRefreshActive,
    () => isCookieRefreshActive(key),
    () => false
  )
}

export function useBrowserCookieRefresh({
  profileId,
  pageRoute,
  destinationRoute,
  enabled,
  onChooseSource
}: BrowserCookieRefreshRoute & {
  /** Defer reads and subscriptions when a surface is closed (e.g. a collapsed toolbar menu). */
  enabled: boolean
  onChooseSource: () => void
}) {
  const mountedRef = useMountedRef()
  const [revision, setRevision] = useState(0)
  const routeKey = cookieRefreshRouteKey({ profileId, pageRoute, destinationRoute })
  // Switching who draws a server's pages also switches the jar its profile row describes.
  const drawnHere = useAppStoreKey(
    'settings',
    (settings) => settings?.browserClientHostedRemoteEnabled !== false
  )
  const sourceKey = `${routeKey}:${drawnHere}`
  const refreshing = useIsCookieRefreshActive({ profileId, pageRoute, destinationRoute })
  const [loaded, setLoaded] = useState<{
    key: string
    source: BrowserCookieRefreshSource | null
    loadedAt: number
  }>({ key: sourceKey, source: null, loadedAt: 0 })
  const onChooseSourceRef = useRef(onChooseSource)
  const routeRef = useRef<BrowserCookieRefreshRoute>({ profileId, pageRoute, destinationRoute })

  useEffect(() => {
    onChooseSourceRef.current = onChooseSource
    routeRef.current = { profileId, pageRoute, destinationRoute }
  }, [onChooseSource, profileId, pageRoute, destinationRoute])

  useEffect(() => {
    if (!enabled) {
      return
    }
    return subscribeCookieRefreshSources(() => setRevision((n) => n + 1))
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let current = true
    void readBrowserCookieRefreshSource(routeRef.current).then((source) => {
      if (current) {
        setLoaded({ key: sourceKey, source, loadedAt: Date.now() })
      }
    })
    return () => {
      current = false
    }
  }, [enabled, sourceKey, revision])

  const source = loaded.key === sourceKey ? loaded.source : null

  const runRefresh = (
    routeSnapshot: BrowserCookieRefreshRoute,
    sourceSnapshot: BrowserCookieRefreshSource,
    keySnapshot: string,
    includeChanged: boolean,
    pairingRevision: CookieRefreshPairingRevision | undefined
  ): void => {
    if (!tryStartCookieRefresh(keySnapshot)) {
      return
    }
    void runBrowserCookieRefresh(routeSnapshot, {
      includeChanged,
      expectedPairingRevision: pairingRevision
    })
      .then((result) =>
        emitBrowserCookieRefreshToast({
          result,
          source: sourceSnapshot,
          onIncludeChanged: () =>
            runRefresh(routeSnapshot, sourceSnapshot, keySnapshot, true, pairingRevision),
          onChooseSource: () => {
            if (mountedRef.current) {
              onChooseSourceRef.current()
            }
          }
        })
      )
      .finally(() => finishCookieRefreshActive(keySnapshot))
  }

  return {
    source,
    loadedAt: loaded.key === sourceKey ? loaded.loadedAt : 0,
    refreshing,
    refresh: (includeChanged = false) => {
      if (!source) {
        return
      }
      const routeSnapshot = { profileId, pageRoute, destinationRoute }
      runRefresh(
        routeSnapshot,
        source,
        routeKey,
        includeChanged,
        captureCookieRefreshPairingRevision(routeSnapshot)
      )
    }
  }
}
