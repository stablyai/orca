// A browser-host lease on a WSL host stays attached while it hosts pages (one hosting none is
// released after two minutes): it must neither keep that host awake on its own nor wake it again
// once its Orca stopped it idle (E9).
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { isWslOrcadEnvironmentId } from '../../../wsl/orcad/wsl-orcad-environment-id'
import { isWslHostIdleStopped } from '../../../wsl/host-lifecycle/wsl-host-idle-stop'

/** Open alone, the lease doesn't keep a WSL host awake; its command results and file requests
 *  still count as use, and its attach stream does not. */
export function browserHostLeaseIdleCapabilities(environmentId: string): string[] {
  return isWslOrcadEnvironmentId(environmentId) ? [IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY] : []
}

/** Not recoverable, so a lease or tunnel ends instead of reconnecting. */
export function browserHostLeaseIdleStoppedError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(RUNTIME_IDLE_STOPPED_ERROR_CODE, RUNTIME_IDLE_STOPPED_MESSAGE)
}

/** A WSL host its Orca stopped idle is never dialled by a lease or a browser tunnel, first attach
 *  or reconnect: each dial spawns wsl.exe, which can boot the distro. Only a person's call wakes
 *  it, and a new lease follows that call (E9). */
export function browserHostIdleStopRefusal(
  environmentId: string | undefined
): RemoteRuntimeClientError | null {
  return environmentId && isWslHostIdleStopped(environmentId)
    ? browserHostLeaseIdleStoppedError()
    : null
}
