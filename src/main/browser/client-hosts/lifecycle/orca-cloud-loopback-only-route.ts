import { app } from 'electron'
import { isOrcaCloudRuntimeConnection } from '../../../hosted-sandbox/cloud-desktop-keys'
import { connectNativeBrowserNetworkTarget } from '../../network/execution-routes/browser-network-execution-route'
import type { LoopbackOnlyRoute } from '../../network/execution-routes/workspace-loopback-host'
import { openExecutionRouteSocketAsDuplex } from '../../network/tunnels/execution-route-socket-duplex'

/** An Orca Cloud sandbox's pages reach public sites from this desktop; only the sandbox's own
 *  loopback goes through it. Other paired servers route everything through the server. */
export function orcaCloudLoopbackOnlyRoute(
  environmentId: string,
  endpoint: string
): { loopbackOnly?: LoopbackOnlyRoute } {
  return isOrcaCloudRuntimeConnection(app.getPath('userData'), environmentId, endpoint)
    ? {
        loopbackOnly: {
          connectPublic: (target) =>
            openExecutionRouteSocketAsDuplex(connectNativeBrowserNetworkTarget(target))
        }
      }
    : {}
}
