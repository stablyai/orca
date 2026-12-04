import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { isRemoteInstallComplete } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Whether a staged slot still holds every artifact; a host stop ends the probe's process group. */
export function probeOrcadSlotComplete(
  remoteDir: string,
  host: RemoteHostPlatform,
  signal: AbortSignal
): Promise<boolean> {
  return isRemoteInstallComplete(
    createLocalOrcadHostTransport({ signal }),
    { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS] },
    remoteDir,
    host,
    { signal }
  )
}
