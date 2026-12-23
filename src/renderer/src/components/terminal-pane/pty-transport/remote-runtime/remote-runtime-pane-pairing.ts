import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'

/** A pane can outlive its stream, including while terminal.create is outstanding. */
export function captureRemotePanePairing(environmentId: string, onRetire: () => void) {
  const id = pairingEnvironmentId(environmentId)
  const lifetime = runtimeEnvironmentLifetime(id)
  const retirement = lifetime.signal
  let registration = getRuntimeEnvironmentRegistration(id)
  let listener: 'idle' | 'active' | 'disposed' = 'idle'

  function isCurrent(): boolean {
    if (retirement.aborted) {
      return false
    }
    const current = getRuntimeEnvironmentRegistration(id)
    // A restored pane may predate catalog hydration. Some direct hosts never have a row.
    registration ??= lifetime.firstRegistration
    if (current === registration) {
      return current !== undefined || id === environmentId
    }
    if (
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
    if (listener === 'idle') {
      listener = 'active'
      if (retirement.aborted) {
        onRetire()
      } else {
        retirement.addEventListener('abort', onRetire, { once: true })
      }
    }
    if (!isCurrent()) {
      throw runtimeEnvironmentPairingChangedError()
    }
    return getRuntimeEnvironmentRevision(id)
  }

  return {
    isCurrent,
    requireCurrentRevision,
    dispose() {
      // Late create cleanup still checks the signal, without retaining the transport.
      listener = 'disposed'
      retirement.removeEventListener('abort', onRetire)
    }
  }
}
