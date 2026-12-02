import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderRelayChannel } from './provider-relay-channel'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { provenGone } from './provider-relay-exit-probes'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

type Spawned = Awaited<ReturnType<ProviderRelayChannel['spawn']>>
type SpawnedRelay = Extract<Spawned, { relayId: string }>
type DaemonProcess = { pid: number; startedAtMs: number; launchNonce?: string }

/** Past the daemon's own end for a never-attached agent (60 s), with room for its close. */
const UNANSWERED_SPAWN_ENDED_MS = 2 * 60_000
/** Tolerance for wall-clock jitter between app and local daemon on the same host. */
const SPAWN_CLOCK_SKEW_MS = 1_000

type UnresolvedSpawn = {
  until: number
  listed: boolean
  /** The daemon start that received this spawn; another start's relays are never closed for it. */
  daemonInstance: string | null
  startedAtMs: number
  /** Original daemon process identity, for exit proof if the daemon is replaced. */
  daemon?: { pid: number; startedAtMs: number }
  /** Known relay id (failed initial attach, or observed live by list on an unanswered spawn). */
  relayId?: string
  /** True for unanswered spawns: never escalated to an unconditional close. */
  unclaimedOnly: boolean
  agentPid?: number
  agentStartTimeMs?: number | null
}

/** Chats whose spawn went unanswered (or whose initial attach failed) and may still have a live
 *  agent: held until the daemon (or OS exit proof) confirms it is gone. */
const unresolved = new Map<string, UnresolvedSpawn>()
/** Orphans whose close is under way. */
const closing = new Set<string>()

function sameDaemonInstance(expected: string | null, observed: string | null | undefined): boolean {
  return expected === null || observed === undefined || observed === null || observed === expected
}

async function daemonProcessGone(entry: UnresolvedSpawn): Promise<boolean> {
  if (!entry.daemon) {
    return false
  }
  return provenGone(
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      pid: entry.daemon.pid,
      processStartTimeMs: Math.round(entry.daemon.startedAtMs),
      spawnToken: ''
    },
    false
  )
}

async function knownRelayProcessesGone(entry: UnresolvedSpawn): Promise<boolean> {
  if (entry.agentPid === undefined || !(await daemonProcessGone(entry))) {
    return false
  }
  return provenGone(
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      pid: entry.agentPid,
      processStartTimeMs: entry.agentStartTimeMs ?? null,
      spawnToken: ''
    },
    false
  )
}

async function canClearWithoutDaemonListing(entry: UnresolvedSpawn): Promise<boolean> {
  if (entry.relayId !== undefined) {
    return knownRelayProcessesGone(entry)
  }
  return Date.now() >= entry.until && daemonProcessGone(entry)
}

/**
 * An unanswered spawn may still start the agent: the daemon can still be preparing it, or another
 * app may hold it. Nothing starts for the chat until the daemon proves no matching relay is live
 * (after the preparation window for an unseen spawn, or as soon as a known/observed relay exits),
 * or OS exit probes prove the old daemon (and observed agent) gone. Only an agent on the same
 * daemon start from this attempt that no app ever took is closed, and only when the daemon
 * advertises `providerRelayUnclaimedClose`.
 */
async function settle(channel: ProviderRelayChannel | null, chatKey: string): Promise<void> {
  const entry = unresolved.get(chatKey)
  if (!entry) {
    return
  }
  const identity = channel?.client.getDaemonIdentity() ?? null
  const clientInstance = identity?.launchNonce ?? null
  if (channel && !sameDaemonInstance(entry.daemonInstance, clientInstance)) {
    if (await canClearWithoutDaemonListing(entry)) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const listed = channel
    ? await (
        entry.relayId !== undefined
          ? channel.list(undefined, [entry.relayId])
          : channel.listChats([chatKey])
      ).catch(() => null)
    : null
  if (listed && !sameDaemonInstance(entry.daemonInstance, listed.daemonInstance)) {
    if (await canClearWithoutDaemonListing(entry)) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (!listed) {
    if (await canClearWithoutDaemonListing(entry)) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const match = listed.relays.find((info) => {
    if (entry.relayId !== undefined) {
      return info.relayId === entry.relayId && info.exit === null
    }
    return (
      info.chatKey === chatKey &&
      info.exit === null &&
      info.spawnedAtMs >= entry.startedAtMs - SPAWN_CLOCK_SKEW_MS
    )
  })
  if (entry.relayId !== undefined && !match) {
    unresolved.delete(chatKey)
    return
  }
  if (entry.relayId === undefined && !match) {
    if (listed.reservedChatKeys?.includes(chatKey)) {
      // Pending prepare() reservation: stay refused without pinning any relay id.
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
    entry.listed = true
    if (Date.now() >= entry.until) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (match && entry.relayId === undefined) {
    // Pin the observed relay so this hold never expires by timeout while it is still running.
    entry.relayId = match.relayId
    entry.until = Number.POSITIVE_INFINITY
    if (typeof match.pid === 'number') {
      entry.agentPid = match.pid
      entry.agentStartTimeMs = await readProcessStartTimeMs(match.pid).catch(() => null)
    }
  }
  // One close per orphan at a time: a retry while it's slow sends no second one.
  if (match && channel && !closing.has(match.relayId)) {
    const canSendClose =
      !entry.unclaimedOnly ||
      (!match.attached && channel.client.getDaemonIdentity()?.providerRelayUnclaimedClose === true)
    if (canSendClose) {
      closing.add(match.relayId)
      const unclaimedOnly = entry.unclaimedOnly ? true : undefined
      void channel
        .close(match.relayId, undefined, unclaimedOnly)
        .catch(() => {})
        .finally(() => closing.delete(match.relayId))
    }
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

/** A deleted chat never launches again: drop its held entry so per-chat state cannot accumulate. */
export function dropUnansweredSpawn(chatKey: string): void {
  unresolved.delete(chatKey)
}

/** Before any start for `chatKey`: refuses while an earlier unanswered or unattached spawn may still run. */
export async function settleUnansweredSpawn(
  channel: () => Promise<ProviderRelayChannel | null>,
  chatKey: string
): Promise<void> {
  const entry = unresolved.get(chatKey)
  if (!entry) {
    return
  }
  // Known/observed relays and expired windows must re-verify exit proof; an unseen spawn already
  // listed within its preparation window stays refused without repeating relayList.
  if (entry.relayId !== undefined || !entry.listed || Date.now() >= entry.until) {
    await settle(await channel(), chatKey)
    if (!unresolved.has(chatKey)) {
      return
    }
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

function spawnMayHaveStarted(error: unknown): boolean {
  return (
    error instanceof DaemonConnectionLostError ||
    error instanceof DaemonRequestTimeoutError ||
    (error instanceof Error &&
      (error.name === 'DaemonConnectionLostError' || error.name === 'DaemonRequestTimeoutError'))
  )
}

/** Closes a spawned relay whose initial attach failed and holds the chat until its exit is proven. */
export async function settleFailedInitialAttach(
  channel: ProviderRelayChannel,
  chatKey: string,
  spawned: SpawnedRelay,
  spawnDaemon: DaemonProcess | null
): Promise<never> {
  channel.release(spawned.relayId)
  const agentStartTimeMs = await readProcessStartTimeMs(spawned.pid).catch(() => null)
  await channel.close(spawned.relayId).catch(() => {})
  // Always hold until the daemon (or OS exit proof) confirms the relay is gone: a close RPC can
  // resolve while the child is still live (`root: 'live'`).
  const now = Date.now()
  unresolved.set(chatKey, {
    until: Number.POSITIVE_INFINITY,
    listed: false,
    daemonInstance:
      spawned.daemonInstance ??
      spawnDaemon?.launchNonce ??
      channel.client.getDaemonIdentity()?.launchNonce ??
      null,
    startedAtMs: now,
    relayId: spawned.relayId,
    unclaimedOnly: false,
    ...(spawnDaemon && typeof spawnDaemon.startedAtMs === 'number'
      ? { daemon: { pid: spawnDaemon.pid, startedAtMs: spawnDaemon.startedAtMs } }
      : {}),
    agentPid: spawned.pid,
    agentStartTimeMs
  })
  throw new KeptProviderRelayUnreachableError(chatKey)
}

function isPreSpawnDaemonProtocolError(error: unknown): boolean {
  return (
    !spawnMayHaveStarted(error) &&
    (error instanceof DaemonProtocolError ||
      (error instanceof Error && error.name === 'DaemonProtocolError'))
  )
}

/** A spawn whose reply is lost refuses the chat's starts until exit is proven; see `settle`. */
export async function spawnSettlingUnanswered(
  channel: ProviderRelayChannel,
  chatKey: string,
  spawn: () => Promise<Spawned>
): Promise<Spawned | null> {
  // Capture daemon identity before spawn: a disconnect clears getDaemonIdentity() before throwing.
  const spawnDaemon = channel.client.getDaemonIdentity()
  const daemonInstance = spawnDaemon?.launchNonce ?? null
  const startedAtMs = Date.now()
  try {
    return await spawn()
  } catch (error) {
    if (!spawnMayHaveStarted(error)) {
      if (isPreSpawnDaemonProtocolError(error)) {
        return null
      }
      throw error
    }
    const now = Date.now()
    unresolved.set(chatKey, {
      until: now + UNANSWERED_SPAWN_ENDED_MS,
      listed: false,
      daemonInstance,
      startedAtMs,
      unclaimedOnly: true,
      ...(spawnDaemon && typeof spawnDaemon.startedAtMs === 'number'
        ? { daemon: { pid: spawnDaemon.pid, startedAtMs: spawnDaemon.startedAtMs } }
        : {})
    })
    // Never a direct start in its place: the daemon may still start this one.
    await settle(channel, chatKey)
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
}
