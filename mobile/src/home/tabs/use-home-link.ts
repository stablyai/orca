import { useLocalSearchParams, useNavigation } from 'expo-router'
import { useEffect, useState } from 'react'
import { HOME_TAB_ROUTE_PARAM } from '../../mobile-web-shell/bridge/app-page/page-home-tab'
import { HOME_LINK_ROUTE_PARAM, type HomeLinkParams, type OpenHomeLink } from './home-link'
import { isHomeTabId } from './home-tabs'

// Clearing the params lets the same link work again. Clear them through the Home screen's navigation:
// on a cold start the root navigator isn't ready for router.setParams yet.
const CLEARED = { tab: undefined, host: undefined }
type HomeNavigation = { setParams: (params: Record<string, undefined>) => void }

/** Calls `open` for each ?tab= link that reaches Home. */
export function useHomeLink(open: OpenHomeLink): void {
  const { tab, host } = useLocalSearchParams<HomeLinkParams>()
  const navigation = useNavigation<HomeNavigation>()
  useEffect(() => {
    if (isHomeTabId(tab)) {
      open(tab, typeof host === 'string' ? host : null)
      navigation.setParams(CLEARED)
    }
  }, [tab, host, navigation, open])
}

function pageParams(tab: string, host: unknown, count: number): Record<string, string> {
  return {
    [HOME_TAB_ROUTE_PARAM]: tab,
    ...(typeof host === 'string' ? { host } : {}),
    [HOME_LINK_ROUTE_PARAM]: String(count)
  }
}

/** The last such link as route params for the page `buildId` draws; a page that takes over from it gets none. */
export function usePageHomeLink(buildId: string): Record<string, string> | null {
  const { tab, host } = useLocalSearchParams<HomeLinkParams>()
  const navigation = useNavigation<HomeNavigation>()
  const [kept, setKept] = useState<{
    count: number
    buildId: string
    params: Record<string, string> | null
  }>({ count: 0, buildId, params: null })
  useEffect(() => {
    if (isHomeTabId(tab)) {
      setKept(({ count }) => ({
        count: count + 1,
        buildId,
        params: pageParams(tab, host, count + 1)
      }))
      navigation.setParams(CLEARED)
    }
  }, [tab, host, navigation, buildId])
  // Named before it is kept, so a page still opening starts on it.
  if (isHomeTabId(tab)) {
    return pageParams(tab, host, kept.count + 1)
  }
  return kept.buildId === buildId ? kept.params : null
}
