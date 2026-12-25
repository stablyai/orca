import * as inventory from './provider-relay-launch-inventory'
import { attached } from './provider-relay-attached-agents'
import { settleSpawnOnlyKeptRelayOrRefuse } from './provider-relay-ended-settlement'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import * as relayRoute from './provider-relay-route'
import * as unattached from './provider-relay-unattached-spawns'

const inFlight = new Map<string, Promise<unknown>>()

/** Runs spawn-only settle-and-spawn sequences for one chat sequentially, preventing concurrent writers. */
export async function serializeChatProviderRelaySpawn<T>(
  chatKey: string,
  run: () => Promise<T>
): Promise<T> {
  const previous = inFlight.get(chatKey) ?? Promise.resolve()
  const next = previous.then(run, run)
  inFlight.set(chatKey, next)
  try {
    return await next
  } finally {
    if (inFlight.get(chatKey) === next) {
      inFlight.delete(chatKey)
    }
  }
}

/**
 * Runs a launch inside the route's spawn admission fence, serializing spawn-only launches per chat
 * so concurrent sends cannot each settle the same kept relay and start two writers.
 */
export async function runWithRelaySpawnAdmission<T>(
  installed: relayRoute.ProviderRelayRoute,
  chatKey: string,
  only: 'spawn' | 'reattach' | undefined,
  run: () => Promise<T>
): Promise<T> {
  const admitted = () =>
    relayRoute.withRelaySpawnAdmission(installed, async () => {
      // Settle any unattached spawn that landed after preflight while this send queued behind admission.
      await unattached.settleUnattachedProviderRelaySpawn(chatKey)
      if (only === 'spawn') {
        if (attached.has(chatKey)) {
          throw new KeptProviderRelayUnreachableError(chatKey)
        }
        if (inventory.keptProviderRelay(chatKey)) {
          await settleSpawnOnlyKeptRelayOrRefuse(chatKey)
        }
      }
      return run()
    })
  return only === 'spawn' ? serializeChatProviderRelaySpawn(chatKey, admitted) : admitted()
}
