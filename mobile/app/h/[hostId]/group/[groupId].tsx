import { useLocalSearchParams } from 'expo-router'
import { workspaceRouteParams } from '../../../../src/navigation/workspace-execution-host'
import { MobileWebShellScreen } from '../../../../src/mobile-web-shell/MobileWebShellScreen'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { firstParam } from '../../../../src/navigation/route-param-reader'
import { parseGroupRouteExecutionHost } from '../../../../src/bots/bot-group-room-host'

// Keep the native shell under the paired desktop's HostStatusGatesContext so it fetches the desktop's
// web bundle rather than checking an SSH server for mobileWeb.bundle.v1; the web page wraps itself in
// withWorkspaceRoute to scope room RPCs and capabilities to executionHost.
export default function MobileBotGroupRoute() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    groupId?: string | string[]
    threadId?: string | string[]
    postId?: string | string[]
    executionHost?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const groupId = firstParam(params.groupId)
  const threadId = firstParam(params.threadId)
  const postId = firstParam(params.postId)
  const target = parseGroupRouteExecutionHost(params.executionHost)
  if (target.kind === 'invalid') {
    return <PageRouteUnavailableScreen hostId={hostId} reason="unreachable-server" />
  }
  const routeParams = {
    ...(threadId ? { threadId } : {}),
    ...(postId ? { postId } : {}),
    ...workspaceRouteParams(target.executionHost)
  }
  const route =
    hostId && groupId
      ? shellScreenRoute({
          pathname: `/h/${encodeURIComponent(hostId)}/group/${encodeURIComponent(groupId)}`,
          ...(Object.keys(routeParams).length === 0 ? {} : { params: routeParams })
        })
      : null
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Keyed on the room and the computer it runs on: a session keeps the grants and route it opened with.
  return <MobileWebShellScreen key={shellScreenRouteKey(route)} hostId={hostId} route={route} />
}
