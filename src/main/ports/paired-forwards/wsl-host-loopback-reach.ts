import { isWslHostRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadDeploymentLink } from '../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { loopbackPortAnswersOutsideForwards } from '../../ssh/port-forwarding/forward-local-port-choice'

/**
 * Whether Windows loopback already reaches a port on a WSL host of this computer, so a link to it
 * opens as is instead of through a forward on the next free port. Mirrored networking, or NAT with
 * localhostForwarding, shares the distro's loopback ports with Windows; a probe tells without
 * starting the distro or reading .wslconfig. Trade-off: in NAT mode without localhostForwarding, a
 * Windows app on that port gets the link, as it would for a local workspace's link.
 */
export async function wslHostPortAnswersOnLoopback(args: {
  port: number
  platform: NodeJS.Platform
  loadEnvironment: () => Promise<{ orcadDeployment?: OrcadDeploymentLink | null } | null>
}): Promise<boolean> {
  // Only a Windows desktop runs WSL distros; a paired machine's or SSH host's loopback isn't this one's.
  if (args.platform !== 'win32') {
    return false
  }
  const environment = await args.loadEnvironment().catch(() => null)
  if (!environment || !isWslHostRuntimeEnvironment(environment)) {
    return false
  }
  // A forward here on that port leads to some server's port; ensuring the forward decides which.
  return loopbackPortAnswersOutsideForwards(args.port)
}
