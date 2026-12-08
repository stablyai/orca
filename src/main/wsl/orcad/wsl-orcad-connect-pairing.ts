/** The pairing a WSL connect verifies its server with, and whether a refusal may be repaired. */
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { WslOrcadConnectionDependencies } from './wsl-orcad-connection-types'
import type { WslOrcadPairingRecovery } from './wsl-orcad-pairing-identity'

export async function wslConnectPairing(
  dependencies: Pick<WslOrcadConnectionDependencies, 'getPairingOffer' | 'pairingRecovery'>,
  environmentId: string,
  options: {
    /** R38: a replaced distro's new server enrolls from its startup offer, as an Add's does. */
    fresh: boolean
    /** The pairing this desktop enrolled with, stored or live. */
    enrolled: () => Promise<PairingOffer | null>
  }
): Promise<{ paired: PairingOffer | null; recovery: WslOrcadPairingRecovery | undefined }> {
  if (options.fresh) {
    return { paired: null, recovery: undefined }
  }
  const persisted = (await dependencies.getPairingOffer?.(environmentId)) ?? null
  return {
    paired: persisted ?? (await options.enrolled()),
    // Repair only persisted enrollment; an in-progress Add has no stored record to repair.
    recovery:
      persisted && dependencies.pairingRecovery
        ? { ...dependencies.pairingRecovery, environmentId }
        : undefined
  }
}
