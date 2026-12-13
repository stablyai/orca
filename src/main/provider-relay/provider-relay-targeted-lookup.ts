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
  providerRelayListingInvalidatedSince,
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
      sameStart: boolean
      epoch: number
    }
  | { kind: 'failed' }

/** Single-flight first targeted probe per daemon start while filter support is unknown. */
const targetedProbes = new Map<
  string,
  { relayId: string; promise: Promise<TargetedProbeOutcome> }
>()

/** Invalidates cached listings and in-flight probes scoped to the affected relay or instance. */
export function invalidateProviderRelayLookup(instance?: string, relayId?: string): void {
  invalidateProviderRelayInstanceListing(instance, relayId)
  if (instance !== undefined) {
    const probe = targetedProbes.get(instance)
    if (probe && (relayId === undefined || probe.relayId === relayId)) {
      targetedProbes.delete(instance)
    }
  } else if (relayId !== undefined) {
    for (const [key, probe] of targetedProbes) {
      if (probe.relayId === relayId) {
        targetedProbes.delete(key)
      }
    }
  } else {
    targetedProbes.clear()
  }
}

async function resolveFromListing(
  entry: InstanceListing,
  relayId: string,
  observe: boolean,
  freshResult: boolean
): Promise<{
  info: ProviderRelayInfo | null
  reportsOutputEnded: boolean
  sameStart: boolean
  fresh: boolean
} | null> {
  const listing = await finishProviderRelayInstanceListing(entry, observe)
  return listing
    ? {
        info: listing.get(relayId) ?? null,
        reportsOutputEnded: entry.reportsOutputEnded,
        sameStart: entry.sameStart === true,
        fresh: freshResult
      }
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
      entry: adoptProviderRelayFullListing(
        channel,
        instance,
        result,
        listingBefore,
        epochBefore,
        sameStart
      )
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
  return { kind: 'targeted', relayId, info, reportsOutputEnded, sameStart, epoch: epochBefore }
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
): Promise<{
  info: ProviderRelayInfo | null
  reportsOutputEnded: boolean
  sameStart: boolean
  fresh: boolean
} | null> {
  let retriedAfterInvalidation = false
  const finishEntry = async (entry: InstanceListing, freshResult: boolean) => {
    const resolved = await resolveFromListing(entry, relayId, observe, freshResult)
    if (
      !entry.invalidated &&
      !providerRelayListingInvalidatedSince(entry.startedAtEpoch, instance, relayId)
    ) {
      return { done: true as const, value: resolved }
    }
    if (retriedAfterInvalidation) {
      return { done: true as const, value: null }
    }
    retriedAfterInvalidation = true
    return { done: false as const }
  }
  const finishTargeted = async (outcome: Extract<TargetedProbeOutcome, { kind: 'targeted' }>) => {
    const stale = () => providerRelayListingInvalidatedSince(outcome.epoch, instance, relayId)
    if (!stale() && outcome.info && !observe) {
      await keepListedProviderRelays(providerRelayChannel(client), instance, [outcome.info])
    }
    if (!stale()) {
      return {
        done: true as const,
        value: {
          info: outcome.info,
          reportsOutputEnded: outcome.reportsOutputEnded,
          sameStart: outcome.sameStart,
          fresh: true
        }
      }
    }
    if (retriedAfterInvalidation) {
      return { done: true as const, value: null }
    }
    retriedAfterInvalidation = true
    return { done: false as const }
  }
  for (;;) {
    const cached = reusableProviderRelayInstanceListing(instance, fresh, relayId)
    if (cached) {
      // Only a listing still awaiting its daemon reply counts as fresh; cleanup-only joins do not.
      const settled = await finishEntry(cached, !cached.answered)
      if (settled.done) {
        return settled.value
      }
      continue
    }
    if (providerRelayFilterSupport(instance) === 'unsupported') {
      const started = startProviderRelayInstanceListing(client, instance, fresh, relayId)
      const settled = await finishEntry(started, !started.answered)
      if (settled.done) {
        return settled.value
      }
      continue
    }
    const inFlightProbe = targetedProbes.get(instance)
    if (inFlightProbe) {
      const probe = await inFlightProbe.promise
      if (probe.kind === 'adopted') {
        const settled = await finishEntry(probe.entry, true)
        if (settled.done) {
          return settled.value
        }
        continue
      }
      if (probe.kind === 'failed') {
        return null
      }
      if (probe.relayId === relayId) {
        const settled = await finishTargeted(probe)
        if (settled.done) {
          return settled.value
        }
      }
      continue
    }
    const needsProbe = providerRelayFilterSupport(instance) !== 'supported'
    let query = querySingleRelay(client, instance, relayId)
    if (needsProbe) {
      const tracked = query.finally(() => {
        if (targetedProbes.get(instance)?.promise === tracked) {
          targetedProbes.delete(instance)
        }
      })
      targetedProbes.set(instance, { relayId, promise: tracked })
      query = tracked
    }
    const outcome = await query
    if (outcome.kind === 'failed') {
      return null
    }
    if (outcome.kind === 'adopted') {
      const settled = await finishEntry(outcome.entry, true)
      if (settled.done) {
        return settled.value
      }
      continue
    }
    const settled = await finishTargeted(outcome)
    if (settled.done) {
      return settled.value
    }
  }
}
