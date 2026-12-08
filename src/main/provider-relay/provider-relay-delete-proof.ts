// A chat's delete proves its relayed run over only by an answer about that same run. The run is the
// record's placement when the delete began; every gate answer is bracketed by checks that the record
// still names it. Placements change only at a new run's process commit (a later fence, and for a
// pooled run a new workload) or when a proof ends a pooled part, so equal at both ends of a wait
// means no other run was recorded in between.
import type { AgentSessionRunPlacement } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { KeptProviderRelay } from './provider-relay-launch-inventory'
import { providerRelayPlacedRunOf } from './provider-relay-placed-records'
import { providerRelayRunGate, type ProviderRelayRunLiveness } from './provider-relay-run-liveness'

export type ProviderRelayDeleteRun = Extract<AgentSessionRunPlacement, { kind: 'relayed' }>

/** The chat's relayed run as its record names it now; null when it names none. */
export function providerRelayDeleteRunOf(chatKey: string): ProviderRelayDeleteRun | null {
  return providerRelayPlacedRunOf(chatKey)?.placement ?? null
}

/** Whether the record still names `captured` (or still names none, when nothing was captured). */
export function providerRelayDeleteRunCurrent(
  chatKey: string,
  captured: ProviderRelayDeleteRun | null
): boolean {
  const current = providerRelayDeleteRunOf(chatKey)
  if (current === null || captured === null) {
    return current === captured
  }
  return (
    current.fence === captured.fence &&
    current.relayId === captured.relayId &&
    current.workload === captured.workload &&
    current.daemon.instance === captured.daemon.instance &&
    current.daemon.pid === captured.daemon.pid &&
    current.daemon.startedAtMs === captured.daemon.startedAtMs
  )
}

/**
 * The run gate's answer about `captured` alone: asked in the same turn as the check that the record
 * names it (the gate reads the record as it is asked), and void if the record changed meanwhile. A
 * missing gate answers 'unknown': a delete never treats an unasked run as gone.
 */
export async function providerRelayDeleteRunGate(
  chatKey: string,
  captured: ProviderRelayDeleteRun | null
): Promise<ProviderRelayRunLiveness> {
  if (!providerRelayDeleteRunCurrent(chatKey, captured)) {
    return 'unknown'
  }
  const verdict = await providerRelayRunGate(chatKey, 'unknown', {
    requireTreeCloseProof: true,
    requireDaemonListing: Boolean(captured?.workload)
  })
  return providerRelayDeleteRunCurrent(chatKey, captured) ? verdict : 'unknown'
}

/** The daemon start a kept relay's row names, when its channel answers for that start now; null
 *  when the row names none or the channel answers for another (the daemon restarted under it). */
export function keptProviderRelayStart(relay: KeptProviderRelay): string | null {
  const row = relay.daemonInstance ?? null
  return row !== null && relay.channel.daemonInstance === row ? row : null
}
