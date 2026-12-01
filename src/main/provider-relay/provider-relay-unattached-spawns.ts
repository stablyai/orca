import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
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
  /** The daemon start that spawned it, when known. */
  instance: string | null
  daemon: { pid: number; startedAtMs: number } | null
}

/** Agents a daemon spawned whose first attach failed, until proven gone; at most one per chat. */
const unattached = new Map<string, UnattachedSpawn>()

/**
 * Ends an agent the daemon spawned that its first attach never took. Throws, and holds the chat's
 * later launches, while the daemon can't prove it gone: a second agent must never start beside it.
 * `daemon`: the spawning client's identity read before the attach, since a disconnect clears it.
 */
export async function endUnattachedProviderRelaySpawn(
  chatKey: string,
  channel: ProviderRelayChannel,
  spawned: { relayId: string; pid: number; daemonInstance?: string },
  daemon: DaemonEndpointIdentity | null
): Promise<void> {
  channel.release(spawned.relayId)
  const instance = spawned.daemonInstance ?? daemon?.launchNonce ?? null
  const spawn: UnattachedSpawn = {
    channel,
    relayId: spawned.relayId,
    pid: spawned.pid,
    instance,
    daemon:
      daemon && daemon.launchNonce === instance
        ? { pid: daemon.pid, startedAtMs: daemon.startedAtMs }
        : null
  }
  unattached.set(chatKey, spawn)
  await settle(chatKey, spawn)
}

/**
 * Before a fresh spawn: a running agent of the same kind the daemon holds for this chat is one no
 * placement claimed (a hold an app restart forgot). It gets the same hold, or the spawn is refused.
 */
export async function settleUnclaimedProviderRelaySpawns(
  chatKey: string,
  agent: string,
  channel: ProviderRelayChannel
): Promise<void> {
  // A shared agent serves many chats: the chat that started it never makes it a second writer.
  if (providerRelayAgentShared(agent)) {
    return
  }
  const daemon = channel.client.getDaemonIdentity()
  const listed = await channel.list().catch(() => null)
  if (!listed) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  for (const info of listed.relays) {
    if (info.chatKey !== chatKey || info.agent !== agent || info.exit !== null) {
      continue
    }
    // Another app's or a newer Orca's agent is not this launch's to end.
    if (info.attached || info.pid === null || isNewerDaemonRelayClient(channel.client)) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    const spawned = { relayId: info.relayId, pid: info.pid, daemonInstance: listed.daemonInstance }
    await endUnattachedProviderRelaySpawn(chatKey, channel, spawned, daemon)
  }
}

/** A deleted chat never launches again: its held spawn goes with it. */
export function dropUnattachedProviderRelaySpawn(chatKey: string): void {
  const spawn = unattached.get(chatKey)
  if (spawn) {
    unattached.delete(chatKey)
    void spawn.channel.close(spawn.relayId).catch(() => {})
  }
}

/** Before any launch for the chat: throws while an unattached spawn of its own may still run. */
export async function settleUnattachedProviderRelaySpawn(chatKey: string): Promise<void> {
  const spawn = unattached.get(chatKey)
  if (spawn) {
    await settle(chatKey, spawn)
  }
}

async function settle(chatKey: string, spawn: UnattachedSpawn): Promise<void> {
  if (!(await provenEnded(spawn))) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (unattached.get(chatKey) === spawn) {
    unattached.delete(chatKey)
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
