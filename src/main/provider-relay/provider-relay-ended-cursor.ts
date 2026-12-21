import { watchProviderRelayProgress } from './provider-relay-progress-watch'
import { currentPlacement } from './provider-relay-placed-records'
import { providerRelayRoute } from './provider-relay-route'
import { providerRelayInstanceClient } from './provider-relay-instance-signals'
import {
  keptProviderRelayAttachable,
  lookupProviderRelayInstance
} from './provider-relay-launch-inventory'
import type { ProviderRelayRunRecord } from './provider-relay-run-liveness'

export async function endedProviderRelayCursor(record: ProviderRelayRunRecord): Promise<{
  cursor: string
  watch: (wake: () => void) => { stop: () => void; ready: Promise<boolean> }
} | null> {
  const route = providerRelayRoute()
  const placement = currentPlacement(record)
  if (!route || placement?.kind !== 'relayed') {
    return null
  }
  const instance = placement.daemon.instance
  const client = await providerRelayInstanceClient(route.all, instance, 3_000)
  const observed =
    client && (await lookupProviderRelayInstance(client, instance, placement.relayId, true, true))
  const info = observed?.info
  if (
    !client?.getDaemonIdentity()?.providerRelayProgress ||
    !observed?.fresh ||
    !observed.sameStart ||
    !info?.exit ||
    !keptProviderRelayAttachable(info, observed.reportsOutputEnded, instance)
  ) {
    return null
  }
  const cursor: [number, number, boolean] = [info.ackedSeq, info.nextSeq, info.outputEnded === true]
  return {
    cursor: JSON.stringify([instance, placement.relayId, ...cursor]),
    watch: (wake) => watchProviderRelayProgress(client, placement.relayId, cursor, wake)
  }
}
