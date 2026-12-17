import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentsRetired,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'

/** A pane can outlive its stream, including while terminal.create is outstanding. */
export function captureRemotePanePairing(environmentId: string, onRetire: () => void) {
  const id = pairingEnvironmentId(environmentId)
  let registration = getRuntimeEnvironmentRegistration(id)
  let retired = false
  let disposed = false
  const stop = onRuntimeEnvironmentsRetired((ids) => {
    if (ids.includes(id)) {
      retired = true
      stop()
      onRetire()
    }
  })

  function isCurrent(): boolean {
    if (retired) {
      return false
    }
    const current = getRuntimeEnvironmentRegistration(id)
    if (current === registration) {
      return current !== undefined || id === environmentId
    }
    if (
      disposed ||
      !registration ||
      !current ||
      registration.revision === current.revision ||
      resolveContinuedRuntimeEnvironmentRevision(id, registration.revision) !== current.revision
    ) {
      return false
    }
    registration = current
    return true
  }

  function requireCurrentRevision(): number | undefined {
    if (!isCurrent()) {
      throw runtimeEnvironmentPairingChangedError()
    }
    return getRuntimeEnvironmentRevision(id)
  }

  return {
    isCurrent,
    requireCurrentRevision,
    dispose() {
      // Freeze the registration for late create cleanup once we stop observing retirements.
      disposed = true
      stop()
    }
  }
}
