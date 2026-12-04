import type { ProviderRelayChannel } from './provider-relay-channel'
import { ProviderRelayCarriedWork } from './provider-relay-carried-work'
import { providerRelayChatDurable } from './provider-relay-durability'
import type { ProviderRelayLaunch } from './provider-relay-launch'
import { carriedFor, policyFor, providerRelayQuitting } from './provider-relay-attached-agents'
import { RelayedProviderChild } from './relayed-provider-child'

/** The child a launch reads its chat's relayed agent through, carrying that chat's open work. */
export function relayedChild(
  channel: ProviderRelayChannel,
  relayId: string,
  pid: number,
  launch: ProviderRelayLaunch,
  passWhileHeld?: (line: string) => boolean
): RelayedProviderChild {
  const carried = new ProviderRelayCarriedWork(launch.markers.markers)
  const child = new RelayedProviderChild({
    channel,
    relayId,
    pid,
    policy: () => policyFor(launch.markers),
    quitting: providerRelayQuitting,
    durable: launch.durable ?? ((force) => providerRelayChatDurable(launch.chatKey, force)),
    ackFloor: carried.withFloor(launch.markers.ackFloor?.()),
    ...(launch.markers.continuation ? { continuation: launch.markers.continuation } : {}),
    ...(passWhileHeld ? { passWhileHeld } : {})
  })
  carriedFor.set(child, carried)
  return child
}
