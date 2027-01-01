import { errorMessage } from '#shared/errors/error-message'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { OrcadHostUnsupportedError } from '../../../orcad/diagnostics/orcad-host-unavailable'
import {
  WslDistroNotRunningError,
  WslOrcadLaunchDeferredError
} from '../../orcad/connection/wsl-orcad-connection-errors'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { OrcadManagedPairingRepairFailedError } from '../../../managed-server/lifecycle/orcad-managed-pairing-repair-failure'
import { wslHostNotConnectedMessage } from '../add-and-remove/wsl-host-add-admission'
import { orcadLaunchBlockedCause } from '../../../managed-server/activation/orcad-launch-blocked'
import { noteWslHostFailure } from '../wsl-host-failure-note'
import { wslHostFailureReason } from '../setup-failures/wsl-host-failure-reason'

/**
 * Liveness keeps reconnecting a running host whose connect failed, so a call that met the failure
 * reads as "not reachable yet" and retries instead of dead-ending its pane. Final: a deferred update,
 * unsupported distro or identity/pairing refusal (they wait on the user) and a no-boot refusal.
 */
export function retryableConnectFailure(distro: string, error: unknown): unknown {
  if (
    error instanceof WslOrcadLaunchDeferredError ||
    error instanceof OrcadHostUnsupportedError ||
    error instanceof WslDistroNotRunningError ||
    // A foreign or unpaired server, or a failed re-pair, needs the user (as on the SSH tunnel path);
    // retrying would run a full deploy per pane until the deadline.
    error instanceof OrcadManagedIdentityError ||
    error instanceof OrcadManagedPairingRejectedError ||
    error instanceof OrcadManagedPairingRepairFailedError ||
    // A launch check that won't clear by itself (or repeated past the limit) needs the user too.
    orcadLaunchBlockedCause(error)?.retry === false
  ) {
    return error
  }
  return noteWslHostFailure(
    notReachableYet(distro, errorMessage(error)),
    wslHostFailureReason(error)
  )
}

/** Liveness is still deciding whether the distro stopped: a pane attaching now retries, never boots. */
export function settlingConnectFailure(distro: string): RemoteRuntimeClientError {
  return noteWslHostFailure(
    notReachableYet(distro, 'it is still settling after its server exited'),
    'contact_lost'
  )
}

/**
 * Refused for now, not for good: a pane that asks before its window reports open work, or before the
 * distro's state is known, retries. Each retry is another no-boot call.
 */
export function notConnectedYetFailure(distro: string): RemoteRuntimeClientError {
  return noteWslHostFailure(
    notReachableYet(distro, wslHostNotConnectedMessage(distro)),
    'not_connected'
  )
}

function notReachableYet(distro: string, reason: string): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'remote_runtime_unavailable',
    // Why this wording: subscriptions cross IPC as a message, and renderers match this phrase.
    `Could not connect to the remote Orca runtime in ${distro} yet: ${reason}`
  )
}

/** A `.catch` handler that rethrows a connect failure in its retryable-or-final form. */
export function rethrowRetryable(distro: string): (error: unknown) => never {
  return (error) => {
    throw retryableConnectFailure(distro, error)
  }
}
