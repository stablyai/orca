import type { ProviderRelayDetachPolicy } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'
import { providerRelayRoute } from './provider-relay-route'

/** The provider's open work at detach, keyed as its markers key it. */
export type ProviderRelayOpenWork = Record<string, string[][]>

/** A shared agent handed back: its daemon's idle stop, and the lines no app needs back. */
export type ProviderRelayHandBack = { idleStopMs: number; forgettable: readonly string[] }

/** What the daemon's idle stop counts for a relay, with the user's current idle stop. */
export function policyFor(
  markers: ProviderRelayWorkMarkers,
  open?: ProviderRelayOpenWork | null,
  /** A shared agent no chat here uses: its own idle stop, and the lines no app needs back. */
  handBack?: ProviderRelayHandBack
): ProviderRelayDetachPolicy {
  return {
    idleStopMs: handBack?.idleStopMs ?? providerRelayRoute()?.idleStopMs() ?? null,
    ...(handBack ? { forgettable: [...handBack.forgettable] } : {}),
    markers: [...markers.markers],
    ...(markers.requests ? { workRequests: [...markers.requests] } : {}),
    ...(markers.quiet ? { quiet: [...markers.quiet] } : {}),
    ...(markers.startApprovals ? { startApprovals: [...markers.startApprovals] } : {}),
    ...(open ? { open } : {})
  }
}
