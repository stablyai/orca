import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BrowserCookieRefreshOptions } from '../../../../../../shared/browser/cookies/browser-cookie-refresh'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  cookieRefreshRouteKey,
  readBrowserCookieRefreshSource,
  runBrowserCookieRefresh,
  type BrowserCookieRefreshRoute,
  type CookieRefreshSnapshot
} from '@/lib/browser/cookies/browser-cookie-refresh'
import {
  finishCookieRefreshActive,
  isCookieRefreshActive,
  subscribeCookieRefreshActive,
  subscribeCookieRefreshSources,
  tryStartCookieRefresh
} from '@/lib/browser/cookies/browser-cookie-refresh-events'
import { emitBrowserCookieRefreshToast } from '@/lib/browser/cookies/browser-cookie-refresh-toast'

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
  const refreshing = useIsCookieRefreshActive({ profileId, pageRoute, destinationRoute })
  const [loaded, setLoaded] = useState<{
    key: string
    snapshot: CookieRefreshSnapshot | null
    loadedAt: number
  }>({ key: routeKey, snapshot: null, loadedAt: 0 })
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
    void readBrowserCookieRefreshSource(routeRef.current).then((snapshot) => {
      if (current) {
        setLoaded({ key: routeKey, snapshot, loadedAt: Date.now() })
      }
    })
    return () => {
      current = false
    }
  }, [enabled, routeKey, revision])

  const snapshot = loaded.key === routeKey ? loaded.snapshot : null

  const runRefresh = (
    displayed: CookieRefreshSnapshot,
    options: BrowserCookieRefreshOptions
  ): void => {
    if (!tryStartCookieRefresh(routeKey)) {
      return
    }
    void runBrowserCookieRefresh(displayed, options)
      .then((result) => {
        const refresh = result.ok ? result.summary.refresh : undefined
        const recordRevision = refresh?.recordRevision
        emitBrowserCookieRefreshToast({
          result,
          source: displayed.source,
          onIncludeChanged:
            refresh && recordRevision
              ? () =>
                  runRefresh(displayed, { recordRevision, changedSites: refresh.keptChangedSites })
              : undefined,
          onChooseSource: () => {
            if (mountedRef.current) {
              onChooseSourceRef.current()
            }
          }
        })
      })
      .finally(() => finishCookieRefreshActive(routeKey))
  }

  return {
    source: snapshot?.source ?? null,
    loadedAt: loaded.key === routeKey ? loaded.loadedAt : 0,
    refreshing,
    refresh: () => {
      if (snapshot) {
        runRefresh(snapshot, { recordRevision: snapshot.source.recordRevision })
      }
    }
  }
}
