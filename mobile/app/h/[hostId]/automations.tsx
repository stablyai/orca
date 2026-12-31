import { useLocalSearchParams } from 'expo-router'
import { MobileWebShellScreen } from '../../../src/mobile-web-shell/MobileWebShellScreen'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { firstParam } from '../../../src/navigation/route-param-reader'

// The page's own params; with none it opens on its list.
const PAGE_PARAMS = ['new', 'automation', 'run', 'runs', 'server', 'reopened'] as const

export default function MobileAutomationsRoute() {
  const params = useLocalSearchParams<
    { hostId?: string | string[] } & Partial<
      Record<(typeof PAGE_PARAMS)[number], string | string[]>
    >
  >()
  const hostId = firstParam(params.hostId)
  const pageParams = Object.fromEntries(
    PAGE_PARAMS.flatMap((name) => {
      const value = firstParam(params[name])
      return value === '' ? [] : [[name, value]]
    })
  )
  const route = hostId
    ? shellScreenRoute({
        pathname: `/h/${encodeURIComponent(hostId)}/automations`,
        ...(Object.keys(pageParams).length === 0 ? {} : { params: pageParams })
      })
    : null
  if (!route) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  return <MobileWebShellScreen key={shellScreenRouteKey(route)} hostId={hostId} route={route} />
}
