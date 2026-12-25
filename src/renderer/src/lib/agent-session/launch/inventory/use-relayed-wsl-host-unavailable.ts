// A relayed WSL host's own reason it can't be reached, for surfaces that would otherwise show only a
// failed probe. Follows both its paired machine's status and the machine's latest host list.
import { useSyncExternalStore } from 'react'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedWslHostUnavailable } from '@/runtime/hosts/platform/relayed-wsl-host-platform-fact'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

export type RelayedWslHostReach =
  | { kind: 'reachable' }
  /** Its machine is still being reached: not yet a reason, nor yet a failure. */
  | { kind: 'checking' }
  | { kind: 'unavailable'; reason: string }

const CHECKING = '\0checking'

/** `reachable` for every host that is not a relayed WSL host. */
export function useRelayedWslHostReach(
  environmentId: string | null | undefined
): RelayedWslHostReach {
  // Re-render on each new list: a host can stop after it was first listed as ready.
  const listed = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  const machineId = environmentId
    ? (parseRelayedWslHostEnvironmentId(environmentId)?.pairedEnvironmentId ?? null)
    : null
  const answer = useRuntimeHostStatusViewSelector(machineId, (entry) => {
    const fact =
      environmentId && machineId
        ? relayedWslHostUnavailable(
            environmentId,
            new Map(entry ? [[machineId, entry]] : []),
            listed
          )
        : null
    return fact ? (fact.pending ? CHECKING : fact.reason) : null
  })
  return answer === null
    ? { kind: 'reachable' }
    : answer === CHECKING
      ? { kind: 'checking' }
      : { kind: 'unavailable', reason: answer }
}
