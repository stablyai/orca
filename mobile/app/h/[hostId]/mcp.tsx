import { useLocalSearchParams } from 'expo-router'
import { MobileWebShellScreen } from '../../../src/mobile-web-shell/MobileWebShellScreen'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { firstParam } from '../../../src/navigation/route-param-reader'
import {
  useWorkspaceExecutionHost,
  workspaceRouteParams
} from '../../../src/navigation/workspace-execution-host'
import { withWorkspaceRoute } from '../../../src/navigation/workspace-route'

/** The shell route for the host's MCP servers, carrying executionHost for remote servers. */
export default withWorkspaceRoute(function MobileMcpServersRoute() {
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  const hostId = firstParam(params.hostId)
  const executionHost = useWorkspaceExecutionHost()
  const routeParams = workspaceRouteParams(executionHost)

  const route = hostId
    ? shellScreenRoute({
        pathname: `/h/${encodeURIComponent(hostId)}/mcp`,
        ...(Object.keys(routeParams).length === 0 ? {} : { params: routeParams })
      })
    : null
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Keyed on the route: a session keeps the grants it opened with, so a new host or server is a remount.
  return <MobileWebShellScreen key={shellScreenRouteKey(route)} hostId={hostId} route={route} />
})
