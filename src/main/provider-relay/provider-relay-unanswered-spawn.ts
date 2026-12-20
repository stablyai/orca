import type { ProviderRelayChannel } from './provider-relay-channel'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  DaemonConnectionLostError,
  DaemonRequestNotWrittenError,
  DaemonRequestTimeoutError,
  PROVIDER_RELAY_SPAWN_UNPROVEN
} from '../daemon/protocol/daemon-errors'
import { isProviderRelayDaemonNoSpawnReason } from '../daemon/protocol/daemon-provider-relay-no-spawn'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import { beginProviderRelaySpawn, retainProviderRelay } from './provider-relay-ownership'
import type { ProviderRelayPlacementLogFields } from './provider-relay-placed-records'
import {
  isProviderRelayNoSpawnReason,
  type ProviderRelayNoSpawnReason
} from './provider-relay-front-pins'

type Spawned = Awaited<ReturnType<ProviderRelayChannel['spawn']>>
type SettledSpawn =
  | Exclude<Spawned, { refused: unknown }>
  | {
      refused: 'stale-bundle' | 'unavailable' | 'chat-running'
      noSpawn?: ProviderRelayNoSpawnReason
    }

/** Past the daemon's own end for a never-attached agent (60 s), with room for its close. */
const UNANSWERED_SPAWN_ENDED_MS = 2 * 60_000

/** Chats whose spawn went unanswered and may still have an agent no app took: until when, and
 *  whether a listing after the loss answered (until one does, each retry asks again). */
const unresolved = new Map<
  string,
  { until: number; listed: boolean; owner?: ProviderRelayPlacementLogFields }
>()
/** Orphans whose close is under way. */
const closing = new Set<string>()

/**
 * An unanswered spawn may still start the agent: the daemon can still be preparing it, or another
 * app may hold it. So nothing starts for the chat until the daemon's own end for an agent no app
 * took has passed, whatever its list shows now. An agent it lists for the chat that no app took is
 * ended meanwhile, never taken (it may run on settings this launch no longer has).
 * Why its own request: a shared listing can be one taken before the spawn.
 */
async function settle(
  channel: ProviderRelayChannel | null,
  chatKey: string,
  recordSpawn?: (relayId: string, pid: number) => Promise<void>,
  spawnedOwner?: ProviderRelayPlacementLogFields
): Promise<never> {
  const instance = channel?.daemonInstance
  const listed = channel ? await channel.listChats([chatKey]).catch(() => null) : null
  const orphan =
    (listed?.daemonInstance === undefined || listed.daemonInstance === instance) &&
    listed?.relays.find(
      (info) =>
        info.chatKey === chatKey &&
        !info.attached &&
        (info.exit === null || info.treeCloseUnproven === true)
    )
  const entry = unresolved.get(chatKey)
  if (entry && listed) {
    entry.listed = true
  }
  const baseOwner = spawnedOwner ?? entry?.owner
  const owner: ProviderRelayPlacementLogFields = {
    ...baseOwner,
    ...(orphan && baseOwner?.daemonInstance !== undefined && instance === baseOwner.daemonInstance
      ? { relayId: orphan.relayId }
      : {})
  }
  if (entry && owner.relayId !== undefined) {
    entry.owner = owner
  }
  // One close per orphan at a time: a retry while it's slow sends no second one.
  if (orphan && channel && channel.daemonInstance === instance && !closing.has(orphan.relayId)) {
    closing.add(orphan.relayId)
    if (recordSpawn && orphan.pid !== null && instance && channel.daemonInstance === instance) {
      await recordSpawn(orphan.relayId, orphan.pid).catch(() => undefined)
    }
    void channel
      .close(orphan.relayId)
      .catch(() => {})
      .finally(() => closing.delete(orphan.relayId))
  }
  throw new KeptProviderRelayUnreachableError(chatKey, 'unreachable', owner)
}

function pruneExpired(now: number): void {
  // Entries are in deadline order, so only the expired ones at the front are reclaimed.
  for (const [chat, { until }] of unresolved) {
    if (now < until) {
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
  if (Date.now() >= entry.until) {
    unresolved.delete(chatKey)
    return
  }
  // Once a listing answered, the window alone decides; until then a retry looks for a leftover.
  if (!entry.listed) {
    const existing = await channel()
    const owner = entry.owner?.daemonInstance
    await settle(owner && owner !== existing?.daemonInstance ? null : existing, chatKey)
  }
  throw new KeptProviderRelayUnreachableError(chatKey, 'unreachable', entry.owner ?? {})
}

export function refusedRelayNoSpawn(spawned: SettledSpawn): ProviderRelayNoSpawnReason | undefined {
  return 'refused' in spawned &&
    spawned.refused === 'unavailable' &&
    isProviderRelayNoSpawnReason(spawned.noSpawn)
    ? spawned.noSpawn
    : undefined
}

/** A lost reply or explicit unproven exit means the daemon may still own this agent. */
function spawnMayHaveStarted(error: unknown): boolean {
  return (
    error instanceof DaemonRequestTimeoutError ||
    (error instanceof Error && error.message === PROVIDER_RELAY_SPAWN_UNPROVEN) ||
    (error instanceof DaemonConnectionLostError && !(error instanceof DaemonRequestNotWrittenError))
  )
}

export const noControlSocketRefusal = (): SettledSpawn => ({
  refused: 'unavailable',
  noSpawn: 'no-control-socket'
})

function samePreparedInstance(
  client: ProviderRelayChannel['client'],
  preparedOn: string | undefined,
  preparedGeneration?: number | null
): boolean {
  if (!preparedOn) {
    return true
  }
  const live = client.getDaemonIdentity()?.launchNonce ?? null
  if (live !== null) {
    return (
      live === preparedOn &&
      (typeof preparedGeneration !== 'number' ||
        client.getAuthenticatedConnectionGeneration?.() === preparedGeneration)
    )
  }
  return (
    (client.getLastHelloDaemonIdentity?.()?.launchNonce ?? null) === preparedOn &&
    (typeof preparedGeneration !== 'number' ||
      client.getLastAuthenticatedConnectionGeneration?.() === preparedGeneration)
  )
}

function isDisconnectedOnPreparedInstance(
  client: ProviderRelayChannel['client'],
  preparedOn: string,
  preparedGeneration?: number | null
): boolean {
  return (
    client.getDaemonIdentity() === null &&
    client.isConnected?.() === false &&
    (client.getLastHelloDaemonIdentity?.()?.launchNonce ?? null) === preparedOn &&
    (typeof preparedGeneration !== 'number' ||
      client.getLastAuthenticatedConnectionGeneration?.() === preparedGeneration)
  )
}

type VerifyPreparedRelayLaunchOptions = {
  routeMatches: () => boolean
  restartInFlight: () => boolean
  currentRaw: () => Promise<DaemonClient | null>
  preparedClient: DaemonClient
  latest: DaemonClient | null
  nonce: string | undefined
  generation: number | null | undefined
  spawnFence?: ProviderRelaySpawnSpec['spawnFence']
}

async function verifyDisconnectedRelayLaunch(
  options: VerifyPreparedRelayLaunchOptions,
  nonce: string
): Promise<'no-control-socket'> {
  const sameClient =
    options.latest === options.preparedClient ||
    (options.latest === null && (await options.currentRaw()) === options.preparedClient)
  const fenceValid =
    !options.spawnFence ||
    (options.spawnFence.instance === nonce && options.spawnFence.deadlineAtMs > Date.now())
  if (
    !options.restartInFlight() &&
    options.routeMatches() &&
    sameClient &&
    fenceValid &&
    isDisconnectedOnPreparedInstance(options.preparedClient, nonce, options.generation)
  ) {
    return 'no-control-socket'
  }
  throw new Error('Terminal service changed during agent startup. Try again.')
}

/** Verify the prepared daemon connection synchronously on the ready path, or prove a same-instance disconnect before any write. */
export function verifyPreparedRelayLaunch(
  options: VerifyPreparedRelayLaunchOptions
): 'ready' | Promise<'no-control-socket'> {
  if (options.restartInFlight() || !options.routeMatches() || !options.nonce) {
    throw new Error('Terminal service changed during agent startup. Try again.')
  }
  if (
    options.latest === options.preparedClient &&
    options.latest.getDaemonIdentity()?.launchNonce === options.nonce &&
    options.latest.getAuthenticatedConnectionGeneration?.() === options.generation
  ) {
    return 'ready'
  }
  return verifyDisconnectedRelayLaunch(options, options.nonce)
}

/** A spawn whose reply is lost refuses the chat's starts until its window ends; see `settle`. */
export async function spawnSettlingUnanswered(
  channel: ProviderRelayChannel,
  chatKey: string,
  spawn: () => Promise<Spawned>,
  recordSpawn?: (relayId: string, pid: number) => Promise<void>,
  preparedOn?: string,
  preparedGeneration?: number | null
): Promise<SettledSpawn> {
  const daemon = channel.client.getDaemonIdentity()
  const instance = daemon?.launchNonce ?? null
  const spawnedOwner: ProviderRelayPlacementLogFields = daemon
    ? { daemonInstance: daemon.launchNonce, daemonPid: daemon.pid }
    : {}
  if (preparedOn && instance !== preparedOn) {
    return isDisconnectedOnPreparedInstance(channel.client, preparedOn, preparedGeneration)
      ? noControlSocketRefusal()
      : { refused: 'unavailable' }
  }
  const finish = beginProviderRelaySpawn(instance)
  try {
    const reply = await spawn()
    if ('relayId' in reply) {
      retainProviderRelay(reply.daemonInstance ?? instance, reply.relayId)
      finish(false)
      return reply
    }
    finish(false)
    if ('refused' in reply && reply.refused === 'unavailable') {
      return samePreparedInstance(channel.client, preparedOn, preparedGeneration) &&
        isProviderRelayDaemonNoSpawnReason(reply.noSpawn)
        ? { refused: 'unavailable', noSpawn: reply.noSpawn }
        : { refused: 'unavailable' }
    }
    return reply
  } catch (error) {
    const unanswered = spawnMayHaveStarted(error)
    finish(unanswered)
    // A daemon's own refusal, or a request never sent, started nothing: the chat starts as before.
    if (!unanswered) {
      if (
        samePreparedInstance(channel.client, preparedOn, preparedGeneration) &&
        error instanceof DaemonRequestNotWrittenError
      ) {
        return { refused: 'unavailable', noSpawn: error.reason }
      }
      return { refused: 'unavailable' }
    }
    if (!recordSpawn) {
      const now = Date.now()
      pruneExpired(now)
      // Moved to the back, keeping the map in deadline order.
      unresolved.delete(chatKey)
      unresolved.set(chatKey, {
        until: now + UNANSWERED_SPAWN_ENDED_MS,
        listed: false,
        owner: spawnedOwner
      })
    }
    // Never a direct start in its place: the daemon may still start this one.
    return await settle(channel, chatKey, recordSpawn, spawnedOwner)
  }
}
