import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  captureProviderRelayInventory,
  settleProviderRelay
} from '../../provider-relay/provider-relay-ownership'

export function isSameRelayStart(client: DaemonClient, instance: string): boolean {
  return client.isConnected() && client.getDaemonIdentity()?.launchNonce === instance
}

export async function listOrcadRelays(
  client: DaemonClient,
  instance: string,
  signal: AbortSignal
): Promise<ProviderRelayListResult> {
  signal.throwIfAborted()
  if (!isSameRelayStart(client, instance) || client.getDaemonIdentity()?.providerRelay !== true) {
    throw new Error('Relay daemon identity unavailable')
  }
  const settle = captureProviderRelayInventory(instance)
  const listing = await client.request<ProviderRelayListResult>('relayList', {}, undefined, signal)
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

export async function reclaimFinishedOrcadRelays(
  client: DaemonClient,
  instance: string,
  listing: ProviderRelayListResult,
  signal: AbortSignal,
  ownsAttempt: () => boolean
): Promise<boolean> {
  if (
    listing.daemonInstance !== instance ||
    countOutstandingOrcadRelays(listing) !== 0 ||
    !isSameRelayStart(client, instance)
  ) {
    return false
  }
  const closed = await mapWithConcurrency(listing.relays, 8, async ({ relayId }) => {
    if (signal.aborted || !ownsAttempt() || !isSameRelayStart(client, instance)) {
      return false
    }
    const reply = await client
      .request<{ closed?: boolean; relayId?: string; daemonInstance?: string }>(
        'relayClose',
        { relayId, finishedOn: instance },
        undefined,
        signal
      )
      .catch(() => null)
    const proven =
      reply?.closed === true &&
      reply.relayId === relayId &&
      reply.daemonInstance === instance &&
      isSameRelayStart(client, instance)
    if (proven) {
      settleProviderRelay(instance, relayId)
    }
    return proven
  })
  return !signal.aborted && closed.every(Boolean)
}
