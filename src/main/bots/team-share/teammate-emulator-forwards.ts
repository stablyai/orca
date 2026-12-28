// A workspace teammate streams the host's simulator as a paired desktop does: `emulator.attach`, then
// a forward of each port it answered. Their forward reaches only those ports, read live from the
// sessions their desktop attached to, so a stopped or switched simulator's ports close with it.
import { eraseRpcMethods, type RpcMethod, type RpcStreamingMethod } from '../../runtime/rpc/core'
import { BrowserTunnelDestinationBlockedError } from '../../browser/network/tunnels/browser-network-tunnel-destination-policy'
import {
  connectPairedPortForwardTarget,
  createNetworkPortForwardMethods
} from '../../runtime/rpc/methods/workspace-ports/network-port-forward'

const [TEAMMATE_PORT_FORWARD] = eraseRpcMethods(
  createNetworkPortForwardMethods(({ runtime, pairedDeviceId }) => (target) => {
    if (
      !pairedDeviceId ||
      !runtime.parts.browser.emulatorPortsWatchedBy(pairedDeviceId).has(target.port)
    ) {
      throw new BrowserTunnelDestinationBlockedError('not_shared')
    }
    return connectPairedPortForwardTarget(target)
  })
)

/** The method a teammate's call runs: their own port forward, else the method as admitted. */
export function withTeammateForwards(
  method: RpcMethod | RpcStreamingMethod
): RpcMethod | RpcStreamingMethod {
  return method.name === TEAMMATE_PORT_FORWARD.name ? TEAMMATE_PORT_FORWARD : method
}
