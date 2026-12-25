import { isWslHostRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadDeploymentLink } from '../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'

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
