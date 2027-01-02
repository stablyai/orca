import { useLocalSearchParams } from 'expo-router'
import { MobileWebShellScreen } from '../../../src/mobile-web-shell/MobileWebShellScreen'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { firstParam } from '../../../src/navigation/route-param-reader'
import {
  HOST_USAGE_VIEW_PARAM,
  HOST_USAGE_WORKSPACE_PARAM
} from '../../../src/fleet/host-usage-route'

/** The shell route for the coordinator's Fleet screen, or one computer's usage by workspace, in `mcp.tsx`'s shape. */
export default function MobileFleetRoute() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    view?: string | string[]
    workspace?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const view = firstParam(params.view)
  const workspace = firstParam(params.workspace)
  const route = hostId
    ? shellScreenRoute({
        pathname: `/h/${encodeURIComponent(hostId)}/fleet`,
        ...(view === HOST_USAGE_VIEW_PARAM
          ? { params: { view, ...(workspace ? { [HOST_USAGE_WORKSPACE_PARAM]: workspace } : {}) } }
          : {})
      })
    : null
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Keyed on the route: a session keeps the grants it opened with, so a new host or view is a remount.
  return <MobileWebShellScreen key={shellScreenRouteKey(route)} hostId={hostId} route={route} />
}
