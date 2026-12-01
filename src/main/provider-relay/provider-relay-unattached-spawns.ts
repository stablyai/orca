import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { provenGone } from './provider-relay-exit-probes'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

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
 */
export async function endUnattachedProviderRelaySpawn(
  chatKey: string,
  channel: ProviderRelayChannel,
  spawned: { relayId: string; pid: number; daemonInstance?: string }
): Promise<void> {
  channel.release(spawned.relayId)
  const identity = channel.client.getDaemonIdentity()
  const instance = spawned.daemonInstance ?? identity?.launchNonce ?? null
  const spawn: UnattachedSpawn = {
    channel,
    relayId: spawned.relayId,
    pid: spawned.pid,
    instance,
    daemon:
      identity && identity.launchNonce === instance
        ? { pid: identity.pid, startedAtMs: identity.startedAtMs }
        : null
  }
  unattached.set(chatKey, spawn)
  await settle(chatKey, spawn)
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
