import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import { getRemoteRuntimePtyOwner } from './remote-runtime-pty-owner'

/** Hold the same registration from the first output observer through the last input byte. */
export function captureRuntimePtyPairing(ptyId: string) {
  const owner = getRemoteRuntimePtyOwner(ptyId)
  return owner && captureRuntimeTargetPairing(owner.target)
}
