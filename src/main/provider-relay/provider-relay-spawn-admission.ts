// The spawn admission of a relayed agent launch, run under the route's shared spawn fence so
// two concurrent launches of one chat can never both pass it. Kept apart from
// app-provider-relays so that file stays under its line budget.
import { traceProviderRelayLaunchFallback } from './provider-relay-capability-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { attached, policyFor, track } from './provider-relay-attached-agents'
import {
  refuseMovedProviderRelayFront,
  type ProviderRelayFrontPin
} from './provider-relay-front-pins'
import { keptProviderRelay } from './provider-relay-launch-inventory'
import type { ProviderRelayLaunch, RelayedProviderProcess } from './provider-relay-launch'
import { noteProviderRelayRunPlacement } from './provider-relay-run-placements'
import { withRelaySpawnAdmission } from './provider-relay-route'
import type { ProviderRelayRoute } from './provider-relay-route'
import { prepareProviderRelaySpawn } from './provider-relay-spawn-request'
import { endUnattachedProviderRelaySpawn } from './provider-relay-unattached-spawns'
import { settleUnansweredSpawn, spawnSettlingUnanswered } from './provider-relay-unanswered-spawn'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import { noteRuntimeReleaseUser } from '../node-runtime/managed-runtime-release-users'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'

export async function runRelaySpawnAdmission(
  installed: ProviderRelayRoute,
  relay: ProviderRelayLaunch,
  launch: ProviderProcessLaunch,
  front: ProviderRelayFrontPin | null,
  relayedChild: (
    channel: ProviderRelayChannel,
    relayId: string,
    pid: number,
    launch: ProviderRelayLaunch
  ) => RelayedProviderChild
): Promise<RelayedProviderProcess | null> {
  const { chatKey, markers, keep } = relay
  return withRelaySpawnAdmission(installed, async () => {
    const current = async () => connectedRelayClient(await installed.current().catch(() => null))
    // An earlier spawn of this chat's that went unanswered is settled before anything starts for it.
    await settleUnansweredSpawn(() => current().then((c) => c && providerRelayChannel(c)), chatKey)
    if (relay.only === 'reattach') {
      return null
    }
    // Two spawn-only launches of one chat would each settle the shared kept relay and each
    // start an agent for it: one live writer per chat. This chat's spawn-only settle-and-spawn
    // sequences run one at a time, so a concurrent launch finished before this fence — its
    // live agent (or the kept relay it left behind) refuses the second spawn.
    if (relay.only === 'spawn' && (attached.get(chatKey) || keptProviderRelay(chatKey))) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    const client = await current()
    // An agent given one daemon start's tool front never runs under another start.
    await refuseMovedProviderRelayFront(chatKey, front, client?.getDaemonIdentity()?.launchNonce)
    const prepared = await prepareProviderRelaySpawn(launch, client, installed.appVersion, relay)
    if (!prepared) {
      return null
    }
    const { spec, identity: spawnedBy } = prepared
    const channel = providerRelayChannel(prepared.client)
    relay.assertBeforeSpawn?.()
    const spawned = await spawnSettlingUnanswered(
      channel,
      chatKey,
      () => channel.spawn(spec, chatKey, policyFor(markers), markers.agent, keep, front?.kept),
      relay.recordSpawn,
      relay.beforeSpawn ? spawnedBy?.launchNonce : undefined
    )
    if (!('relayId' in spawned)) {
      const why = 'refused' in spawned ? spawned.refused : spawned.spawnError.code
      return traceProviderRelayLaunchFallback('relay spawn refused', why)
    }
    await relay.recordSpawn?.(spawned.relayId, spawned.pid)
    await refuseMovedProviderRelayFront(relay.chatKey, front, spawned.daemonInstance, () =>
      channel.close(spawned.relayId)
    )
    // A daemon kept from an older build doesn't record, so this one does.
    if (!spawned.releaseUsersRecorded) {
      void noteRuntimeReleaseUser([spec.command, ...spec.args], spawned.pid)
    }
    const child = relayedChild(channel, spawned.relayId, spawned.pid, relay)
    try {
      await child.start(0)
    } catch {
      // Throws while the spawned agent may still run; only one proven gone lets the caller start its own.
      await endUnattachedProviderRelaySpawn(relay, channel, spawned, spawnedBy)
      return null
    }
    track(relay.chatKey, child, relay.markers)
    noteProviderRelayRunPlacement(
      relay.chatKey,
      prepared.client,
      spawned.relayId,
      spawned.daemonInstance
    )
    return { managed: relayedManagedProcess(child), child, reattached: false }
  })
}
