import { firstParam, workspaceExecutionHostsMatch } from '../../navigation/route-param-reader'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'

export function peerBoundPageRoute(
  route: BridgeInitRoute,
  hostId: string,
  params: {
    hostId?: string | string[]
    executionHost?: string | string[]
    expectedPeerFingerprint?: string | string[]
  }
): BridgeInitRoute {
  const fingerprint = firstParam(params.expectedPeerFingerprint)
  return fingerprint &&
    firstParam(params.hostId) === hostId &&
    workspaceExecutionHostsMatch(params.executionHost, route.params?.executionHost) &&
    !route.params?.expectedPeerFingerprint
    ? { ...route, params: { ...route.params, expectedPeerFingerprint: fingerprint } }
    : route
}
