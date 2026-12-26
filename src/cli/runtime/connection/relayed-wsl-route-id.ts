// Kept apart from relayed-wsl-route.ts so the client parses a selector without loading the relay contract.
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost,
  type RelayedWslHostTarget
} from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'

/** `--environment relayed-wsl:<serverId>:<hostId>`: the host, and the machine it is reached through. */
export type RelayedWslRoute = RelayedWslHostTarget & {
  executionHost: `runtime:${string}`
}

export function relayedWslRouteFor(selector: string | null | undefined): RelayedWslRoute | null {
  const target = parseRelayedWslHostEnvironmentId(selector)
  return target ? { ...target, executionHost: relayedWslExecutionHost(target) } : null
}
