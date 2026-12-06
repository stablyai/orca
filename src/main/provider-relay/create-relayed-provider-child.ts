import { carriedFor, policyFor, providerRelayQuitting } from './provider-relay-attached-agents'
import { ProviderRelayCarriedWork } from './provider-relay-carried-work'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { providerRelayChatDurable } from './provider-relay-durability'
import type { ProviderRelayLaunch } from './provider-relay-launch'
import { RelayedProviderChild } from './relayed-provider-child'

function relayedChild(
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

export { relayedChild }
