import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { provenGone } from './provider-relay-exit-probes'
import { retainProviderRelay, settleProviderRelay } from './provider-relay-ownership'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import {
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding
} from './provider-relay-launch-inventory'
import { providerRelayAgentShared } from './provider-relay-shared-agents'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'
import type { ProviderRelayLaunch } from './provider-relay-launch'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

type UnattachedSpawn = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  /** The agent's start time, so a reused pid proves it gone. */
  startedAtMs: number | null
  /** The daemon start that spawned it, when known. */
  instance: string | null
  daemon: { pid: number; startedAtMs: number } | null
  /** Fenced durable attempts require daemon tree proof rather than root-PID-only fallback. */
  fenced?: boolean
}

const SETTLE_TREE_WAIT_MS = 3_000

/** Agents a daemon spawned whose first attach failed, until proven gone; at most one per chat. */
const unattached = new Map<string, UnattachedSpawn>()

/**
 * Ends an agent the daemon spawned that its first attach never took. Throws while the daemon can't
 * prove it gone, and holds the chat's later launches until it can; a shared agent's key is its own
 * and never launched again, so it holds none. `daemon`: the spawning client's identity, read before
 * the spawn since a disconnect clears it.
 */
export async function endUnattachedProviderRelaySpawn(
  launch: Pick<ProviderRelayLaunch, 'recordSpawn'> & {
    chatKey: string
    markers: { agent: string }
  },
  channel: ProviderRelayChannel,
  spawned: { relayId: string; pid: number; daemonInstance?: string },
  daemon: DaemonEndpointIdentity | null
): Promise<void> {
  const { chatKey } = launch
  const instance = spawned.daemonInstance ?? daemon?.launchNonce ?? null
  retainProviderRelay(instance, spawned.relayId)
  channel.release(spawned.relayId)
  const spawn: UnattachedSpawn = {
    channel,
    relayId: spawned.relayId,
    pid: spawned.pid,
    // Read before the close, while the agent still runs.
    startedAtMs: await readProcessStartTimeMs(spawned.pid).catch(() => null),
    instance,
    daemon:
      daemon && daemon.launchNonce === instance
        ? { pid: daemon.pid, startedAtMs: daemon.startedAtMs }
        : null,
    fenced: launch.recordSpawn !== undefined
  }
  if (!launch.recordSpawn && !providerRelayAgentShared(launch.markers.agent)) {
    unattached.set(chatKey, spawn)
  }
  await settle(chatKey, spawn)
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
    throw new KeptProviderRelayUnreachableError(chatKey, 'unreachable', {
      relayId: spawn.relayId,
      ...(spawn.instance ? { daemonInstance: spawn.instance } : {}),
      ...(spawn.daemon ? { daemonPid: spawn.daemon.pid } : {})
    })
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
    // An untagged reply (an older daemon) speaks for whichever start the client reached by then.
    const listedBy = listed?.daemonInstance ?? channel.client.getDaemonIdentity()?.launchNonce
    if (!listed || listedBy !== instance) {
      return false
    }
    const found = listed.relays.find((relay) => relay.relayId === relayId)
    const info =
      found && spawn.fenced
        ? await settleEndedProviderRelayTree(
            found,
            localProcess(spawn.pid, spawn.startedAtMs),
            SETTLE_TREE_WAIT_MS,
            { client, instance }
          )
        : found
    if (
      !info &&
      listed.daemonInstance === instance &&
      channel.client.getDaemonIdentity()?.launchNonce === instance
    ) {
      settleProviderRelay(instance, relayId)
    }
    const reportsOutputEnded = listed.closesFinishedRelays === true
    return (
      !info ||
      (!keptProviderRelayOutstanding(info) &&
        !keptProviderRelayAttachable(info, reportsOutputEnded, instance) &&
        (!spawn.fenced || info.treeCloseUnproven !== true))
    )
  }
  if (spawn.fenced) {
    return false
  }
  // Its daemon start no longer answers here: only it and its agent both proven gone end the run.
  const { daemon } = spawn
  const gone =
    daemon !== null &&
    (await provenGone(localProcess(daemon.pid, Math.round(daemon.startedAtMs)), false)) &&
    (await provenGone(localProcess(spawn.pid, spawn.startedAtMs), false))
  if (gone && instance) {
    settleProviderRelay(instance, relayId)
  }
  return gone
}

function localProcess(pid: number, processStartTimeMs: number | null) {
  return { hostId: LOCAL_EXECUTION_HOST_ID, pid, processStartTimeMs, spawnToken: '' }
}
