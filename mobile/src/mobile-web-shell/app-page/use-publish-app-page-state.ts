import { useCallback, useEffect, type RefObject } from 'react'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'
import { usePageAppPresence } from '../page-document/use-page-app-presence'
import type { usePageFoldDivision } from '../page-geometry/page-fold-division'
import { useShellPageStorageRefresh } from '../page-storage/use-shell-page-storage-refresh'
import type { BridgeAppFacts } from '../bridge/app-page/bridge-app-page'

/** Tells the page about each change after the answer it started with. */
export function usePublishAppPageState(
  hostRef: RefObject<BridgeHost | null>,
  page: {
    facts: BridgeAppFacts
    refreshStorage: Parameters<typeof useShellPageStorageRefresh>[0]
    colorScheme: Parameters<BridgeHost['publishColorScheme']>[0]
    uiLocale: Parameters<BridgeHost['publishUiLocale']>[0]
    keyboardInset: number
    fold: Pick<ReturnType<typeof usePageFoldDivision>, 'division' | 'geometry' | 'safeAreaInsets'>
  }
): void {
  const { colorScheme, uiLocale, keyboardInset, fold } = page
  useEffect(() => hostRef.current?.publishAppFacts(), [hostRef, page.facts])
  useShellPageStorageRefresh(
    page.refreshStorage,
    useCallback(() => hostRef.current?.publishStorage(), [hostRef])
  )
  useEffect(() => hostRef.current?.publishColorScheme(colorScheme), [colorScheme, hostRef])
  useEffect(() => hostRef.current?.publishUiLocale(uiLocale), [hostRef, uiLocale])
  useEffect(() => hostRef.current?.publishKeyboardInset(keyboardInset), [hostRef, keyboardInset])
  useEffect(
    () => hostRef.current?.publishSafeAreaInsets(fold.safeAreaInsets),
    [fold.safeAreaInsets, hostRef]
  )
  useEffect(() => hostRef.current?.publishPageGeometry(fold.geometry), [fold.geometry, hostRef])
  useEffect(() => hostRef.current?.publishFoldDivision(fold.division), [fold.division, hostRef])
  usePageAppPresence('', (frame) => hostRef.current?.sendAppFrame(frame))
}
