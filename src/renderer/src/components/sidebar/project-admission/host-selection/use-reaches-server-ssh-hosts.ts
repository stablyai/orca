import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'

/** Whether this client can use the paired server's own SSH hosts: the server relays clients to
 *  them, and is not itself reached through another server. */
export function useReachesServerSshHosts(environmentId: string | null): boolean {
  return useRuntimeHostStatusViewSelector(
    parseRelayedWslHostEnvironmentId(environmentId) ? null : environmentId,
    (entry) =>
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY
      ) === true
  )
}
