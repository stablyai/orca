import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel } from './provider-relay-channel'
import {
  captureProviderRelayInventory,
  captureProviderRelayObservation
} from './provider-relay-ownership'
import {
  RELAY_LIST_TIMEOUT_MS,
  adoptProviderRelayFullListing,
  currentProviderRelayInstanceListing,
  currentProviderRelayListingEpoch,
  finishProviderRelayInstanceListing,
  invalidateProviderRelayInstanceListing,
  noteProviderRelayFilterSupport,
  noteTargetedProviderRelayObservation,
  providerRelayFilterSupport,
  reusableProviderRelayInstanceListing,
  startProviderRelayInstanceListing,
  type InstanceListing
} from './provider-relay-instance-listing'
import { keepListedProviderRelays } from './provider-relay-listing-cleanup'

type TargetedProbeOutcome =
  | { kind: 'adopted'; entry: InstanceListing }
  | {
      kind: 'targeted'
      relayId: string
      info: ProviderRelayInfo | null
      reportsOutputEnded: boolean
    }
  | { kind: 'failed' }

/** Single-flight first targeted probe per daemon start while filter support is unknown. */
const targetedProbes = new Map<string, Promise<TargetedProbeOutcome>>()

/** Invalidates cached listings and in-flight probes after a shared relay hand-back/exit. */
export function invalidateProviderRelayLookup(instance?: string, relayId?: string): void {
  invalidateProviderRelayInstanceListing(instance, relayId)
  if (instance !== undefined) {
    targetedProbes.delete(instance)
  } else {
    targetedProbes.clear()
  }
}

async function resolveFromListing(
  entry: InstanceListing,
  relayId: string,
  observe: boolean
): Promise<{ info: ProviderRelayInfo | null; reportsOutputEnded: boolean } | null> {
  const listing = await finishProviderRelayInstanceListing(entry, observe)
  return listing
    ? { info: listing.get(relayId) ?? null, reportsOutputEnded: entry.reportsOutputEnded }
    : null
}

async function querySingleRelay(
  client: DaemonClient,
  instance: string,
  relayId: string
): Promise<TargetedProbeOutcome> {
  const channel = providerRelayChannel(client)
  const listingBefore = currentProviderRelayInstanceListing(instance)
  const epochBefore = currentProviderRelayListingEpoch()
  const settleObservation = captureProviderRelayObservation(instance, relayId)
  const settleInventory = captureProviderRelayInventory(instance)
  const result = await withTimeout(
    channel.list(RELAY_LIST_TIMEOUT_MS, [relayId]).catch(() => null),
    RELAY_LIST_TIMEOUT_MS,
    null
  )
  // A reply from another start (the client reconnected) says nothing about this one.
  if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
    return { kind: 'failed' }
  }
  const sameStart =
    result.daemonInstance === instance && client.getDaemonIdentity()?.launchNonce === instance
  // An older daemon ignores `relayIds` and returns every relay; adopt that full list and fall back.
  if (result.relays.some((relay) => relay.relayId !== relayId)) {
    noteProviderRelayFilterSupport(instance, 'unsupported')
    if (sameStart && settleInventory) {
      settleInventory(new Set(result.relays.map(({ relayId: id }) => id)))
    }
    return {
      kind: 'adopted',
      entry: adoptProviderRelayFullListing(channel, instance, result, listingBefore, epochBefore)
    }
  }
  noteProviderRelayFilterSupport(
    instance,
    result.listsChats === true || result.closesFinishedRelays === true ? 'supported' : 'unsupported'
  )
  const reportsOutputEnded = result.closesFinishedRelays === true
  const info = result.relays.find((relay) => relay.relayId === relayId) ?? null
  noteTargetedProviderRelayObservation(
    instance,
    relayId,
    info,
    reportsOutputEnded,
    listingBefore,
    epochBefore
  )
  if (!info && sameStart && settleObservation) {
    settleObservation()
  }
  return { kind: 'targeted', relayId, info, reportsOutputEnded }
}

/**
 * One relay's state from its daemon start. Reuses an in-flight or fresh full listing when one
 * exists; otherwise asks only for `relayId`. If an older daemon ignores `relayIds`, adopts its
 * full reply and falls back to the 2 s coalesced full listing for concurrent and later callers.
 */
export async function lookupProviderRelayInstance(
  client: DaemonClient,
  instance: string,
  relayId: string,
  fresh = false,
  observe = false
): Promise<{ info: ProviderRelayInfo | null; reportsOutputEnded: boolean } | null> {
  let retriedAfterInvalidation = false
  for (;;) {
    const cached = reusableProviderRelayInstanceListing(instance, fresh)
    if (cached) {
      const resolved = await resolveFromListing(cached, relayId, observe)
      if (!cached.invalidated || retriedAfterInvalidation) {
        return resolved
      }
      retriedAfterInvalidation = true
      continue
    }
    if (providerRelayFilterSupport(instance) === 'unsupported') {
      const entry = startProviderRelayInstanceListing(client, instance, fresh)
      const resolved = await resolveFromListing(entry, relayId, observe)
      if (!entry.invalidated || retriedAfterInvalidation) {
        return resolved
      }
      retriedAfterInvalidation = true
      continue
    }
    const inFlightProbe = targetedProbes.get(instance)
    if (inFlightProbe) {
      const probe = await inFlightProbe
      if (probe.kind === 'adopted') {
        const resolved = await resolveFromListing(probe.entry, relayId, observe)
        if (!probe.entry.invalidated || retriedAfterInvalidation) {
          return resolved
        }
        retriedAfterInvalidation = true
        continue
      }
      if (probe.kind === 'failed') {
        return null
      }
      if (probe.relayId === relayId) {
        if (probe.info && !observe) {
          await keepListedProviderRelays(providerRelayChannel(client), instance, [probe.info])
        }
        return { info: probe.info, reportsOutputEnded: probe.reportsOutputEnded }
      }
      continue
    }
    const needsProbe = providerRelayFilterSupport(instance) !== 'supported'
    let query = querySingleRelay(client, instance, relayId)
    if (needsProbe) {
      const tracked = query.finally(() => {
        if (targetedProbes.get(instance) === tracked) {
          targetedProbes.delete(instance)
        }
      })
      targetedProbes.set(instance, tracked)
      query = tracked
    }
    const outcome = await query
    if (outcome.kind === 'failed') {
      return null
    }
    if (outcome.kind === 'adopted') {
      const resolved = await resolveFromListing(outcome.entry, relayId, observe)
      if (!outcome.entry.invalidated || retriedAfterInvalidation) {
        return resolved
      }
      retriedAfterInvalidation = true
      continue
    }
    if (outcome.info && !observe) {
      await keepListedProviderRelays(providerRelayChannel(client), instance, [outcome.info])
    }
    return { info: outcome.info, reportsOutputEnded: outcome.reportsOutputEnded }
  }
}
