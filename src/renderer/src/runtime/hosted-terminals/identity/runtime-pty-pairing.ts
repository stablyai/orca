import { observedRuntimeEnvironmentRuntimeId } from '../../rpc/compatibility/runtime-compatibility-cache'
import { runtimeEnvironmentPairingChangedError } from '../../rpc/environment-revisions/runtime-environment-pairing-refresh'
import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import { getRemoteRuntimePtyOwner } from './remote-runtime-pty-owner'

/** Hold the same registration from the first output observer through the last input byte. */
export function captureRuntimePtyPairing(ptyId: string) {
  const owner = getRemoteRuntimePtyOwner(ptyId)
  if (!owner) {
    return null
  }
  const pairing = captureRuntimeTargetPairing(owner.target)
  // Relayed WSL can replace the runtime without rotating the parent pairing.
  const observed = () => observedRuntimeEnvironmentRuntimeId(owner.target.environmentId)
  let runtimeId = observed()
  const isCurrent = (id = observed()): boolean => {
    runtimeId ??= id
    return pairing.isCurrent() && (id === undefined || id === runtimeId)
  }
  const assertCurrent = (id?: string | null): void => {
    if (id === null || !isCurrent(id)) {
      throw runtimeEnvironmentPairingChangedError()
    }
  }
  return { ...owner, revision: pairing.revision, isCurrent, assertCurrent }
}

export type RuntimePtyPairing = ReturnType<typeof captureRuntimePtyPairing>
