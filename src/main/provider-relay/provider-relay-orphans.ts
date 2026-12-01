import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { provenGone } from './provider-relay-exit-probes'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import { providerRelayAgentShared } from './provider-relay-shared-agents'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'

type UnattachedSpawn = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  /** The daemon start that holds it, when known. */
  instance: string | null
  daemon: { pid: number; startedAtMs: number } | null
}

/** Agents a daemon spawned whose first attach failed, until proven gone; at most one per chat. */
const unattached = new Map<string, UnattachedSpawn>()
/** Running agents a daemon listed with no app attached, by chat and relay; bounded by listed relays. */
const listedUnattached = new Map<string, Map<string, UnattachedSpawn>>()

function unattachedSpawn(
  channel: ProviderRelayChannel,
  relayId: string,
  pid: number,
  instance: string | null,
  daemon: DaemonEndpointIdentity | null
): UnattachedSpawn {
  return {
    channel,
    relayId,
    pid,
    instance,
    daemon:
      daemon && daemon.launchNonce === instance
        ? { pid: daemon.pid, startedAtMs: daemon.startedAtMs }
        : null
  }
}

/**
 * Ends an agent the daemon spawned that its first attach never took. Throws while the daemon can't
 * prove it gone, and holds the chat's later launches until it can; a shared agent's key is its own
 * and never launched again, so it holds none. `daemon`: the spawning client's identity, read before
 * the spawn since a disconnect clears it.
 */
export async function endUnattachedProviderRelaySpawn(
  launch: { chatKey: string; markers: { agent: string } },
  channel: ProviderRelayChannel,
  spawned: { relayId: string; pid: number; daemonInstance?: string },
  daemon: DaemonEndpointIdentity | null
): Promise<void> {
  const { chatKey } = launch
  channel.release(spawned.relayId)
  const instance = spawned.daemonInstance ?? daemon?.launchNonce ?? null
  const spawn = unattachedSpawn(channel, spawned.relayId, spawned.pid, instance, daemon)
  if (!providerRelayAgentShared(launch.markers.agent)) {
    unattached.set(chatKey, spawn)
  }
  if (!(await provenEnded(spawn))) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (unattached.get(chatKey) === spawn) {
    unattached.delete(chatKey)
  }
}

/**
 * A daemon's listing: a running agent no app is attached to may be one an app restart forgot. A
 * newer Orca's agents are its own; a shared one serves many chats and is its owner's to end.
 */
export function noteListedProviderRelays(
  channel: ProviderRelayChannel,
  relays: readonly ProviderRelayInfo[],
  instance: string
): void {
  if (isNewerDaemonRelayClient(channel.client)) {
    return
  }
  const identity = channel.client.getDaemonIdentity()
  for (const info of relays) {
    const { chatKey, pid } = info
    if (!chatKey || pid === null || info.attached || info.exit !== null) {
      continue
    }
    if (typeof info.agent === 'string' && providerRelayAgentShared(info.agent)) {
      continue
    }
    const spawns = listedUnattached.get(chatKey) ?? new Map<string, UnattachedSpawn>()
    spawns.set(info.relayId, unattachedSpawn(channel, info.relayId, pid, instance, identity))
    listedUnattached.set(chatKey, spawns)
  }
}

/** The chat's run placement named it and it was reattached here: it is that run, not an orphan. */
export function claimListedProviderRelay(chatKey: string, relayId: string): void {
  const spawns = listedUnattached.get(chatKey)
  spawns?.delete(relayId)
  if (spawns?.size === 0) {
    listedUnattached.delete(chatKey)
  }
}

/**
 * Before any launch: throws while an unattached spawn of the chat's may still run. `listed`, once
 * the chat's placed agent was reattached or proven gone: any other running agent a daemon listed
 * for it is one no run claims, so each is closed, and the launch refused until proven gone.
 */
export async function settleUnclaimedProviderRelays(chatKey: string, listed = false) {
  const spawn = unattached.get(chatKey)
  if (spawn && !(await provenEnded(spawn))) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (spawn && unattached.get(chatKey) === spawn) {
    unattached.delete(chatKey)
  }
  for (const [relayId, orphan] of listed ? (listedUnattached.get(chatKey) ?? []) : []) {
    if (!(await provenEnded(orphan))) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    claimListedProviderRelay(chatKey, relayId)
  }
}

/** A deleted chat never launches again: its held agents go with it. */
export function dropUnattachedProviderRelaySpawns(chatKey: string): void {
  const spawns = [unattached.get(chatKey), ...(listedUnattached.get(chatKey)?.values() ?? [])]
  unattached.delete(chatKey)
  listedUnattached.delete(chatKey)
  for (const spawn of spawns) {
    void spawn?.channel.close(spawn.relayId).catch(() => {})
  }
}

async function provenEnded(spawn: UnattachedSpawn): Promise<boolean> {
  const { channel, relayId, instance } = spawn
  const client = await connectedRelayClient(channel.client)
  if (instance !== null && client?.getDaemonIdentity()?.launchNonce === instance) {
    // A close that fails or times out proves nothing; only the same start's listing does.
    await channel.close(relayId).catch(() => {})
    const listed = await channel.list(undefined, [relayId]).catch(() => null)
    if (!listed || (listed.daemonInstance ?? instance) !== instance) {
      return false
    }
    const info = listed.relays.find((relay) => relay.relayId === relayId)
    return !info || info.exit !== null
  }
  // Its daemon start no longer answers here: only it and its agent both proven gone end the run.
  const { daemon } = spawn
  return (
    daemon !== null &&
    (await provenGone(localProcess(daemon.pid, Math.round(daemon.startedAtMs)), false)) &&
    (await provenGone(localProcess(spawn.pid, null), false))
  )
}

function localProcess(pid: number, processStartTimeMs: number | null) {
  return { hostId: LOCAL_EXECUTION_HOST_ID, pid, processStartTimeMs, spawnToken: '' }
}
