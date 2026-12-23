import { refreshManagedOrcadPairing } from '../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ServeReadiness } from '../../server/serve-readiness'
import { tunneledOrcadPairingCode } from './orcad-tunneled-pairing'
import type { PrepareOrcadUpdateTransportRepair } from './orcad-update-transport-repair'

/** Saves the pairing a managed server published after an update, rollback or restart. */
export async function refreshMaintainedOrcadPairing(
  userDataPath: string,
  environmentId: string,
  readiness: ServeReadiness,
  prepareTransportRepair?: PrepareOrcadUpdateTransportRepair
): Promise<KnownRuntimeEnvironment> {
  // Reuse the enrolled grant after restart so pairing cannot replace this desktop’s identity (#29042).
  // Re-read because census may have repaired pairing or moved the tunnel port meanwhile.
  const current = await resolveEnvironment(userDataPath, environmentId)
  const localPort = getOrcadSshDeployment(current)?.localPort
  if (localPort === undefined) {
    throw new Error('This server is no longer managed over SSH.')
  }
  const enrolled = getPreferredPairingOffer(current)
  const pairingCode = tunneledOrcadPairingCode(readiness, localPort, enrolled)
  const noteTransportRepair = prepareTransportRepair?.(environmentId)
  const updated = await refreshManagedOrcadPairing(userDataPath, environmentId, pairingCode)
  if (updated.pairingRevision !== current.pairingRevision) {
    noteTransportRepair?.()
  }
  return updated
}
