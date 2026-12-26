import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { BRIDGE_WORKSPACE_PEER_ROUTES_GRANT } from '../mobile-web-shell/bridge/page-lifecycle/workspace-peer-route-support'

export function useWorkspacePeerRouteSupport(): boolean {
  return (
    usePageBridgeClient()
      .getShellSession()
      ?.grants.native.includes(BRIDGE_WORKSPACE_PEER_ROUTES_GRANT) === true
  )
}
