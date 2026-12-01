import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderRelayChannel } from './provider-relay-channel'
import {
  DaemonConnectionLostError,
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
  /** Known relay id when spawn answered but initial attach failed; held until proven exited. */
  relayId?: string
  /** Original daemon and agent process identities, for exit proof if the daemon is replaced. */
  daemon?: { pid: number; startedAtMs: number }
  agentPid?: number
  agentStartTimeMs?: number | null
}

/** Chats whose spawn went unanswered (or whose initial attach/close failed) and may still have an
 *  agent no app took: until when, whether a listing on that daemon start answered, and which
 *  daemon start / attempt it belongs to. */
const unresolved = new Map<string, UnresolvedSpawn>()
/** Orphans whose close is under way. */
const closing = new Set<string>()

function sameDaemonInstance(expected: string | null, observed: string | null | undefined): boolean {
  return expected === null || observed === undefined || observed === null || observed === expected
}

async function knownRelayProcessesGone(entry: UnresolvedSpawn): Promise<boolean> {
  if (!entry.daemon || entry.agentPid === undefined) {
    return false
  }
  const daemonGone = await provenGone(
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      pid: entry.daemon.pid,
      processStartTimeMs: Math.round(entry.daemon.startedAtMs),
      spawnToken: ''
    },
    false
  )
  if (!daemonGone) {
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

/**
 * An unanswered spawn may still start the agent: the daemon can still be preparing it, or another
 * app may hold it. So nothing starts for the chat until the daemon's own end for an agent no app
 * took has passed, whatever its list shows now. Only an agent on the same daemon start from this
 * attempt that no app ever took is ended meanwhile, never taken (it may run on settings this
 * launch no longer has).
 * Why its own request: a shared listing can be one taken before the spawn.
 */
async function settle(channel: ProviderRelayChannel | null, chatKey: string): Promise<void> {
  const entry = unresolved.get(chatKey)
  const clientInstance = channel?.client.getDaemonIdentity()?.launchNonce ?? null
  if (channel && entry && !sameDaemonInstance(entry.daemonInstance, clientInstance)) {
    if (entry.relayId !== undefined && (await knownRelayProcessesGone(entry))) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const listed = channel
    ? await (
        entry?.relayId !== undefined
          ? channel.list(undefined, [entry.relayId])
          : channel.listChats([chatKey])
      ).catch(() => null)
    : null
  if (listed && entry && !sameDaemonInstance(entry.daemonInstance, listed.daemonInstance)) {
    if (entry.relayId !== undefined && (await knownRelayProcessesGone(entry))) {
      unresolved.delete(chatKey)
      return
    }
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  if (!listed && entry?.relayId !== undefined && (await knownRelayProcessesGone(entry))) {
    unresolved.delete(chatKey)
    return
  }
  const orphan = listed?.relays.find((info) => {
    if (entry?.relayId !== undefined) {
      return info.relayId === entry.relayId && info.exit === null
    }
    return (
      info.chatKey === chatKey &&
      !info.attached &&
      info.exit === null &&
      info.spawnedAtMs >= (entry?.startedAtMs ?? 0) - SPAWN_CLOCK_SKEW_MS
    )
  })
  // A known relay from a failed initial attach may have been claimed on the daemon before the
  // reply dropped (clearing its 60s unclaimed timer): clear the hold once its daemon proves it gone.
  if (entry?.relayId !== undefined && listed && !orphan) {
    unresolved.delete(chatKey)
    return
  }
  if (entry && listed && entry.relayId === undefined) {
    entry.listed = true
  }
  // One close per orphan at a time: a retry while it's slow sends no second one.
  if (orphan && channel && !closing.has(orphan.relayId)) {
    closing.add(orphan.relayId)
    const unclaimedOnly = entry?.relayId === undefined ? true : undefined
    void channel
      .close(orphan.relayId, undefined, unclaimedOnly)
      .catch(() => {})
      .finally(() => closing.delete(orphan.relayId))
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

function pruneExpired(now: number): void {
  // Entries without a known relayId are in deadline order; known relays stay until proven gone.
  for (const [chat, entry] of unresolved) {
    if (entry.relayId !== undefined) {
      continue
    }
    if (now < entry.until) {
      break
    }
    unresolved.delete(chat)
  }
}

/** Before anything starts for a chat whose spawn went unanswered: refused until its window ends. */
export async function settleUnansweredSpawn(
  channel: () => Promise<ProviderRelayChannel | null>,
  chatKey: string
): Promise<void> {
  const entry = unresolved.get(chatKey)
  if (!entry) {
    return
  }
  if (entry.relayId === undefined && Date.now() >= entry.until) {
    unresolved.delete(chatKey)
    return
  }
  // Known relays recheck on every retry until proven gone; unanswered spawns list once then wait out the window.
  if (entry.relayId !== undefined || !entry.listed) {
    await settle(await channel(), chatKey)
    if (!unresolved.has(chatKey)) {
      return
    }
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

/** Only a reply lost on the way (a timeout, or the connection dropping after the request went
 *  out) can hide a started agent; the daemon refuses before anything starts. */
function spawnMayHaveStarted(error: unknown): boolean {
  return (
    error instanceof DaemonRequestTimeoutError ||
    // `request` throws this before sending anything when there is no socket.
    (error instanceof DaemonConnectionLostError && error.message !== 'Not connected')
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
  pruneExpired(now)
  unresolved.delete(chatKey)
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
    ...(spawnDaemon && typeof spawnDaemon.startedAtMs === 'number'
      ? { daemon: { pid: spawnDaemon.pid, startedAtMs: spawnDaemon.startedAtMs } }
      : {}),
    agentPid: spawned.pid,
    agentStartTimeMs
  })
  throw new KeptProviderRelayUnreachableError(chatKey)
}

/** A spawn whose reply is lost refuses the chat's starts until its window ends; see `settle`. */
export async function spawnSettlingUnanswered(
  channel: ProviderRelayChannel,
  chatKey: string,
  spawn: () => Promise<Spawned>
): Promise<Spawned> {
  // Capture daemon identity before spawn: a disconnect clears getDaemonIdentity() before throwing.
  const daemonInstance = channel.client.getDaemonIdentity()?.launchNonce ?? null
  const startedAtMs = Date.now()
  try {
    return await spawn()
  } catch (error) {
    // A daemon's own refusal, or a request never sent, started nothing: the chat starts as before.
    if (!spawnMayHaveStarted(error)) {
      return { refused: 'unavailable' }
    }
    const now = Date.now()
    pruneExpired(now)
    // Moved to the back, keeping the map in deadline order.
    unresolved.delete(chatKey)
    unresolved.set(chatKey, {
      until: now + UNANSWERED_SPAWN_ENDED_MS,
      listed: false,
      daemonInstance,
      startedAtMs
    })
    // Never a direct start in its place: the daemon may still start this one.
    await settle(channel, chatKey)
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
}
