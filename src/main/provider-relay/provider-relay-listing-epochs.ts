import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'

/** Scoped invalidation epochs so one relay's hand-back/exit never churns unrelated relays or instances. */
const MAX_TRACKED_INSTANCES = 64
const MAX_TRACKED_RELAY_EPOCHS = 2_048

let epochCounter = 0
let globalListingEpoch = 0
let evictedInstanceEpoch = 0
let evictedRelayEpoch = 0
const instanceListingEpochs = new Map<string, number>()
const relayListingEpochs = new Map<string, number>()

export function touchBoundedEntry<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  maxEntries = MAX_TRACKED_INSTANCES,
  onEvict?: (evictedValue: V) => void
): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest !== undefined && oldest !== key) {
      const evictedValue = map.get(oldest)
      map.delete(oldest)
      if (evictedValue !== undefined) {
        onEvict?.(evictedValue)
      }
    }
  }
}

export function currentProviderRelayListingEpoch(): number {
  return epochCounter
}

function relayEpochOf(relayId: string): number {
  return relayListingEpochs.get(relayId) ?? evictedRelayEpoch
}

export function providerRelayListingInvalidatedSince(
  startedAtEpoch: number,
  instance: string,
  relayId?: string
): boolean {
  const instanceEpoch = instanceListingEpochs.get(instance) ?? evictedInstanceEpoch
  const relayEpoch = relayId !== undefined ? relayEpochOf(relayId) : 0
  return Math.max(globalListingEpoch, instanceEpoch, relayEpoch) > startedAtEpoch
}

export function partitionRelaysSinceEpoch(
  relays: readonly ProviderRelayInfo[],
  startedAtEpoch: number | undefined
): { answer: Map<string, ProviderRelayInfo> } {
  const answer = new Map<string, ProviderRelayInfo>()
  for (const info of relays) {
    if (startedAtEpoch === undefined || relayEpochOf(info.relayId) <= startedAtEpoch) {
      answer.set(info.relayId, info)
    }
  }
  return { answer }
}

export function bumpProviderRelayListingEpoch(instance?: string, relayId?: string): void {
  epochCounter++
  if (relayId !== undefined) {
    touchBoundedEntry(relayListingEpochs, relayId, epochCounter, MAX_TRACKED_RELAY_EPOCHS, (v) => {
      evictedRelayEpoch = Math.max(evictedRelayEpoch, v)
    })
  } else if (instance !== undefined) {
    touchBoundedEntry(instanceListingEpochs, instance, epochCounter, MAX_TRACKED_INSTANCES, (v) => {
      evictedInstanceEpoch = Math.max(evictedInstanceEpoch, v)
    })
  } else {
    globalListingEpoch = epochCounter
  }
}
