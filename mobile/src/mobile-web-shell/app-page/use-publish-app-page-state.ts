import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'
import { usePageAppPresence } from '../page-document/use-page-app-presence'
import type { usePageFoldDivision } from '../page-geometry/page-fold-division'
import { usePublishKeyboardInset } from '../page-geometry/use-publish-keyboard-inset'
import { useShellPageStorageRefresh } from '../page-storage/use-shell-page-storage-refresh'
import type { BridgeAppFacts } from '../bridge/app-page/bridge-app-page'

/** Tells the page about each change after the answer it started with. */
export function usePublishAppPageState(
  hostRef: RefObject<BridgeHost | null>,
  page: {
    facts: BridgeAppFacts
    refreshStorage: Parameters<typeof useShellPageStorageRefresh>[0]
    colorScheme: Parameters<BridgeHost['publishColorScheme']>[0]
    fontScale: number
    uiLocale: Parameters<BridgeHost['publishUiLocale']>[0]
    fold: Pick<ReturnType<typeof usePageFoldDivision>, 'division' | 'geometry' | 'safeAreaInsets'>
    route: { pathname: string; params: Record<string, string> }
  }
): void {
  const { colorScheme, fontScale, uiLocale, fold } = page
  useEffect(() => hostRef.current?.publishAppFacts(), [hostRef, page.facts])
  useShellPageStorageRefresh(
    page.refreshStorage,
    useCallback(() => hostRef.current?.publishStorage(), [hostRef])
  )
  useEffect(() => hostRef.current?.publishColorScheme(colorScheme), [colorScheme, hostRef])
  useEffect(() => hostRef.current?.publishFontScale(fontScale), [fontScale, hostRef])
  useEffect(() => hostRef.current?.publishUiLocale(uiLocale), [hostRef, uiLocale])
  usePublishKeyboardInset(
    useCallback<BridgeHost['publishKeyboardInset']>(
      (...told) => hostRef.current?.publishKeyboardInset(...told),
      [hostRef]
    )
  )
  useEffect(
    () => hostRef.current?.publishSafeAreaInsets(fold.safeAreaInsets),
    [fold.safeAreaInsets, hostRef]
  )
  useEffect(() => hostRef.current?.publishPageGeometry(fold.geometry), [fold.geometry, hostRef])
  useEffect(() => hostRef.current?.publishFoldDivision(fold.division), [fold.division, hostRef])
  // The answer the page started with carries the first one.
  const routeKey = JSON.stringify(page.route)
  const told = useRef(routeKey)
  useEffect(() => {
    if (told.current !== routeKey) {
      told.current = routeKey
      hostRef.current?.publishRoute(JSON.parse(routeKey))
    }
  }, [hostRef, routeKey])
  usePageAppPresence('', (frame) => hostRef.current?.sendAppFrame(frame))
}
