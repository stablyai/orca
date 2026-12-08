import { isWslHostRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadDeploymentLink } from '../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { forgetPairedPortForwards, restorePairedPortForwards } from './paired-port-forwards'
import { savedPairedPortForwards } from './paired-port-forward-saved'

/** A WSL distro here in mirrored mode shares Windows loopback; NAT keeps forwards, as a Windows app may hold the port. */
export async function wslHostSharesLoopback(args: {
  platform: NodeJS.Platform
  loadEnvironment: () => Promise<{ orcadDeployment?: OrcadDeploymentLink | null } | null>
  mirrored: () => Promise<boolean>
}): Promise<boolean> {
  // Only a Windows desktop runs WSL distros; a paired machine's or SSH host's loopback isn't this one's.
  if (args.platform !== 'win32') {
    return false
  }
  const environment = await args.loadEnvironment().catch(() => null)
  return !!environment && isWslHostRuntimeEnvironment(environment) && (await args.mirrored())
}

/** Restores a reconnected server's saved forwards, except a mirrored WSL host's, which are dropped. */
export async function restoreOrDropPairedPortForwards(
  environmentId: string,
  sharesLoopback: (environmentId: string) => Promise<boolean>
): Promise<void> {
  // Older builds forwarded a mirrored WSL host's ports to the next free one; those only hold ports.
  if (
    savedPairedPortForwards(environmentId)?.forwards.length &&
    (await sharesLoopback(environmentId).catch(() => false))
  ) {
    return forgetPairedPortForwards(environmentId)
  }
  return restorePairedPortForwards(environmentId)
}
