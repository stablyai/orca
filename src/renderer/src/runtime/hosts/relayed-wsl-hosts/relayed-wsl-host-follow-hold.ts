// A relayed WSL host its machine stopped idle is followed only once listed awake again (E9): a
// stream reopened meanwhile is only refused, and its retries would reach the machine for hours.
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isFollowableRelayedWslHost,
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

function mayFollow(environmentId: string): boolean {
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  // Not a relayed WSL host (or no longer listed): nothing here holds it.
  return view === null || isFollowableRelayedWslHost(view)
}

/** Null when the host may be followed now. Otherwise `resume` runs once, when its machine lists it
 *  awake (a person's wake re-reads the list); the returned function cancels that. */
export function holdUntilRelayedHostFollowable(
  environmentId: string,
  resume: () => void
): (() => void) | null {
  if (mayFollow(environmentId)) {
    return null
  }
  const stop = subscribeRelayedWslHosts(() => {
    if (mayFollow(environmentId)) {
      stop()
      resume()
    }
  })
  return stop
}
