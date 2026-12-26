import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { captureProviderRelayInventory } from '../../provider-relay/provider-relay-ownership'
import { remainingDaemonRequestTimeoutMs } from '../../daemon/launch/daemon-request-deadline'

export function isSameRelayStart(client: DaemonClient, instance: string): boolean {
  return client.isConnected() && client.getDaemonIdentity()?.launchNonce === instance
}

export async function listOrcadRelays(
  client: DaemonClient,
  instance: string,
  deadlineMs: number,
  signal: AbortSignal
): Promise<ProviderRelayListResult> {
  signal.throwIfAborted()
  const supportsRelay = client.getDaemonIdentity()?.providerRelay === true
  if (!supportsRelay || Date.now() >= deadlineMs || !isSameRelayStart(client, instance)) {
    throw new Error('Relay daemon identity unavailable')
  }
  const settle = captureProviderRelayInventory(instance)
  const budget = remainingDaemonRequestTimeoutMs(deadlineMs)
  const listing = await client.request<ProviderRelayListResult>('relayList', {}, budget, signal)
  if (
    !Array.isArray(listing.relays) ||
    listing.daemonInstance !== instance ||
    !isSameRelayStart(client, instance)
  ) {
    throw new Error('Relay daemon changed during inventory')
  }
  settle?.(new Set(listing.relays.map(({ relayId }) => relayId)))
  return listing
}

function relayReadyToReclaim(relay: ProviderRelayInfo): boolean {
  return (
    relay.attached === false &&
    relay.exit != null &&
    relay.outputEnded === true &&
    relay.exitDelivered === true &&
    relay.treeCloseUnproven !== true &&
    relay.pendingCount === 0 &&
    Number.isSafeInteger(relay.nextSeq) &&
    Number.isSafeInteger(relay.ackedSeq) &&
    relay.ackedSeq >= relay.nextSeq - 1
  )
}

export function countOutstandingOrcadRelays(listing: ProviderRelayListResult): number {
  return listing.closesFinishedRelays === true
    ? listing.relays.reduce((count, relay) => count + Number(!relayReadyToReclaim(relay)), 0)
    : listing.relays.length
}
