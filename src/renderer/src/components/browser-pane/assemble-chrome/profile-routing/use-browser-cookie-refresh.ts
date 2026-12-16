import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BrowserCookieRefreshOptions } from '../../../../../../shared/browser/cookies/browser-cookie-refresh'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStoreEntry, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  cookieRefreshRouteKey,
  readBrowserCookieRefreshSource,
  refreshEnvironmentId,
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
  const route = { profileId, pageRoute, destinationRoute }
  const routeKey = cookieRefreshRouteKey(route)
  const refreshing = useIsCookieRefreshActive(route)
  const environmentId = enabled ? refreshEnvironmentId(route) : null
  const pairedId = environmentId && pairingEnvironmentId(environmentId)
  const pairingRevision = useAppStoreKeyWhen(
    Boolean(pairedId),
    'runtimeEnvironments',
    (environments) =>
      pairedId
        ? listedRuntimeEnvironmentRevision(
            environments.find((env) => env.id === pairedId),
            pairedId
          )
        : undefined,
    undefined
  )
  const profile = useAppStoreEntry(
    'browserSessionProfilesByHostId',
    environmentId ? toRuntimeExecutionHostId(environmentId) : null,
    (profiles) => profiles?.find((entry) => entry.id === profileId)
  )
  const sourceKey = JSON.stringify([routeKey, pairingRevision, revision])
  const [loaded, setLoaded] = useState<{
    key: string
    profile: typeof profile
    snapshot: CookieRefreshSnapshot | null
    loadedAt: number
  } | null>(null)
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
        setLoaded({ key: sourceKey, profile, snapshot, loadedAt: Date.now() })
      }
    })
    return () => {
      current = false
    }
  }, [enabled, sourceKey, profile])

  const current = enabled && loaded?.key === sourceKey && loaded.profile === profile ? loaded : null
  const snapshot = current?.snapshot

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
    loadedAt: current?.loadedAt ?? 0,
    refreshing,
    refresh: () => {
      if (snapshot) {
        runRefresh(snapshot, { recordRevision: snapshot.source.recordRevision })
      }
    }
  }
}
