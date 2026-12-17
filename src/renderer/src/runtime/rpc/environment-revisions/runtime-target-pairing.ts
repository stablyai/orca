import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { runtimeEnvironmentPairingChangedError } from './runtime-environment-pairing-refresh'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision
} from './runtime-environment-revision'

/** A removed and re-added host may reuse a revision. Only its original registration can answer. */
export function captureRuntimeTargetPairing(
  target: RuntimeClientTarget,
  expectedRevision?: number
) {
  const id = target.kind === 'environment' ? pairingEnvironmentId(target.environmentId) : null
  const registration = id === null ? undefined : getRuntimeEnvironmentRegistration(id)
  const revision = expectedRevision ?? (id === null ? undefined : getRuntimeEnvironmentRevision(id))
  const isCurrent = (): boolean =>
    id === null ||
    (revision !== undefined &&
      getRuntimeEnvironmentRegistration(id) === registration &&
      getRuntimeEnvironmentRevision(id) === revision)
  const assertCurrent = (): void => {
    if (!isCurrent()) {
      throw runtimeEnvironmentPairingChangedError()
    }
  }
  return { revision, isCurrent, assertCurrent }
}
