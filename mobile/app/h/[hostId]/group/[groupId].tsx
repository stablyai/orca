import { useLocalSearchParams } from 'expo-router'
import { MobileWebShellScreen } from '../../../../src/mobile-web-shell/MobileWebShellScreen'
import { shellScreenRoute } from '../../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import {
  firstParam,
  readWorkspaceRouteExecutionHost
} from '../../../../src/navigation/route-param-reader'

// The room runs on the page like a chat, where photos are shrunk before they upload.
// `[hostId]` stays the paired connection, as every workspace route's; a server's room rides
// `executionHost` like a workspace does, and the page scopes the room's calls by it.
export default function MobileBotGroupRoute() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    groupId?: string | string[]
    executionHost?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const groupId = firstParam(params.groupId)
  const executionHost = readWorkspaceRouteExecutionHost(params.executionHost)
  const route =
    hostId && groupId
      ? shellScreenRoute({
          pathname: `/h/${encodeURIComponent(hostId)}/group/${encodeURIComponent(groupId)}`,
          // The page scopes a room by this, the same way a workspace route names its server.
          ...(executionHost === undefined ? {} : { params: { executionHost } })
        })
      : null
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Keyed on the room and the computer it runs on: a session keeps the grants and route it opened with.
  return (
    <MobileWebShellScreen
      key={`${route.pathname}?${executionHost ?? ''}`}
      hostId={hostId}
      route={route}
    />
  )
}
