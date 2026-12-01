import { connectedRelayClient } from './provider-relay-connected-client'
import { traceProviderRelayLaunchFallback } from './provider-relay-capability-fallback'
import { settleUnansweredSpawn, spawnSettlingUnanswered } from './provider-relay-unanswered-spawn'
export {
  dropListedProviderRelay,
  stopListedDedicatedProviderRelay
} from './provider-relay-chat-drop'
import { noteRuntimeReleaseUser } from '../node-runtime/managed-runtime-release-users'
export {
  keptProviderRelaySpawnToken,
  keptRunningProviderRelayPid,
  providerRelayKeptFromLastRun,
  providerRelayRunIdleStoppedThisRun,
  forgetProviderRelayRunVerdict,
  providerRelayRunUnknown,
  registerReattachableProviderRelayAgent
} from './provider-relay-launch-inventory'
import {
  forgetKeptProviderRelay,
  rememberKeptProviderRelay,
  keptProviderRelayAttachable,
  providerRelayAgentOpensEnded,
  noteProviderRelayReattachedFromLastRun,
  keptProviderRelay
} from './provider-relay-launch-inventory'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
export { settleListedEndedProviderRelay } from './provider-relay-ended-settlement'
export { type KeptProviderRelay, keptProviderRelay } from './provider-relay-launch-inventory'
import { providerRelayRoute, withRelaySpawnAdmission } from './provider-relay-route'
import { providerRelayRunGate } from './provider-relay-run-liveness'
import type { ProviderRelayProvenEnd } from './provider-relay-ended-agent-proof'
import {
  markProvenRestart,
  offProvenStart,
  provenRestartAdmitted
} from './provider-relay-placed-records'
import { refuseUnprovenUnroutedRun } from './provider-relay-unrouted-gate'
export { refuseUnprovenUnroutedRun } from './provider-relay-unrouted-gate'
import {
  forgetProviderRelayRunPlacement,
  noteProviderRelayRunPlacement
} from './provider-relay-run-placements'
export {
  installProviderRelayRoute,
  listProviderRelaysAtLaunch,
  providerRelayMayKeepChat,
  providerRelayRouteInstalled,
  type ProviderRelayRoute
} from './provider-relay-route'
export {
  installProviderRelayRunGate,
  providerRelayRunGateInstalled,
  providerRelayRunLiveness,
  unroutedProviderRelayRunLiveness,
  type ProviderRelayRunLiveness,
  type ProviderRelayRunRecord
} from './provider-relay-run-liveness'
export {
  setProviderRelayRunPlacement,
  takeProviderRelayRunPlacement
} from './provider-relay-run-placements'
import {
  attached,
  carriedFor,
  handedBack,
  policyFor,
  providerRelayQuitting,
  reattachedChildren,
  relayOf,
  track,
  detachProviderRelayForQuit
} from './provider-relay-attached-agents'
export {
  beginProviderRelayQuit,
  detachProviderRelayForQuit,
  detachProviderRelayToDaemon,
  hasAttachedProviderRelay,
  providerRelayDetachesSettled,
  providerRelayHandedOffAtQuit,
  providerRelayQuitting,
  providerRelayReattached,
  providerRelayRunOutlivesQuit,
  takeProviderRelayHandedBack,
  type ProviderRelayOpenWork
} from './provider-relay-attached-agents'
export {
  onProviderRelayQuit,
  registerPooledProviderRelayChat,
  trackProviderRelayQuitWork,
  type PooledProviderRelayChat
} from './provider-relay-pooled-chats'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  providerRelayRebinding
} from './provider-relay-kept-rebind'
export { KeptProviderRelayEndedError, KeptProviderRelayUnreachableError }
export { withProviderRelayRebind } from './provider-relay-kept-rebind'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { RelayedProviderChild } from './relayed-provider-child'
import { providerRelayChatDurable } from './provider-relay-durability'
export { providerRelayChatDurable }
export { installProviderRelayDurability } from './provider-relay-durability'
import { prepareProviderRelaySpawn } from './provider-relay-spawn-request'
import { ProviderRelayCarriedWork } from './provider-relay-carried-work'
import { relayedManagedProcess } from './relayed-managed-process'
import {
  endUnattachedProviderRelaySpawn,
  settleUnattachedProviderRelaySpawn
} from './provider-relay-unattached-spawns'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  refuseMovedProviderRelayFront,
  refuseUnrelayedFront,
  launchProviderRelayFrontPin,
  type ProviderRelayFrontPin
} from './provider-relay-front-pins'

export type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'

import { attachSharedProviderRelay } from './provider-relay-shared-attach'
import type { ProviderRelayLaunch, RelayedProviderProcess } from './provider-relay-launch'
export type { ProviderRelayLaunch, RelayedProviderProcess }

/** How long one chat's hand-back waits for its paused reader, apart from quit's shared deadline. */
const KEEP_READER_WAIT_MS = 2_000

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

/**
 * The chat's agent kept from before this app started, attached from its last acked line. The
 * inventory row stays until the attach works or the daemon proves the agent gone; anything in
 * between refuses the start, so no second writer runs beside a kept agent.
 */
async function reattachListed(launch: ProviderRelayLaunch): Promise<RelayedProviderProcess | null> {
  const relay = keptProviderRelay(launch.chatKey)
  if (!relay) {
    return null
  }
  const { channel, info } = relay
  let [endedSince, newerRefused] = [false, false]
  const connected = (await connectedRelayClient(channel.client)) !== null
  if (keptProviderRelayAttachable(info, relay.reportsOutputEnded) && connected) {
    const child = relayedChild(channel, info.relayId, info.pid, launch, launch.passWhileHeld)
    const attach = await child.start(info.ackedSeq).catch(() => null)
    // An agent that ended can't answer the chat's open, unless its integration opens ended ones.
    endedSince = (attach?.exit ?? null) !== null && !providerRelayAgentOpensEnded(info.agent)
    if (attach && !endedSince) {
      forgetKeptProviderRelay(launch.chatKey, relay)
      relayOf.set(child, relay)
      noteProviderRelayRunPlacement(launch.chatKey, channel.client, info.relayId)
      reattachedChildren.add(child)
      noteProviderRelayReattachedFromLastRun(launch.chatKey)
      handedBack.delete(launch.chatKey)
      carriedFor.get(child)?.take(child.attachResult?.openWork)
      track(launch.chatKey, child, launch.markers)
      const keep = async (): Promise<void> => {
        // A failed detach request still hands the agent off (as at quit); it is listed again
        // either way, so the next open reattaches it rather than starting a second agent.
        await child.detach(policyFor(launch.markers), KEEP_READER_WAIT_MS).catch(() => {})
        child.dropHeldOutput()
        if (attached.get(launch.chatKey) === child) {
          attached.delete(launch.chatKey)
        }
        rememberKeptProviderRelay(launch.chatKey, relay)
        handedBack.add(launch.chatKey)
      }
      // A reattached agent is relayed before its placement commits: quit hands it back even then.
      const handOff = () =>
        providerRelayQuitting() ? detachProviderRelayForQuit(launch.chatKey, null) : null
      const managed = relayedManagedProcess(child, handOff)
      return { managed, child, reattached: true, keep }
    }
    // Nothing takes this attach's held output: it goes, so the channel keeps none of it.
    channel.release(info.relayId)
    if (attach) {
      await channel.detach(info.relayId).catch(() => {})
    }
    // A newer Orca's daemon that lists the relay but won't attach it needs that Orca.
    newerRefused = !endedSince && isNewerDaemonRelayClient(channel.client)
  }
  return settleEndedKeptProviderRelay(launch.chatKey, relay, {
    endedSince,
    newerRefused,
    connected
  })
}

/**
 * Starts the chat's agent under the daemon, or reattaches the one it kept running. Null means
 * relaying isn't available here (old or other-bundle daemon, unreadable folder, refused), and
 * the caller launches the agent itself exactly as before.
 */
export async function launchRelayedProviderProcess(
  launch: ProviderProcessLaunch,
  relay: ProviderRelayLaunch
): Promise<RelayedProviderProcess | null> {
  // Before anything below changes: a refused open retires nothing.
  await refuseUnprovenUnroutedRun(relay.chatKey)
  handedBack.delete(relay.chatKey)
  forgetProviderRelayRunPlacement(relay.chatKey)
  // An agent spawned for this chat whose first attach failed may still run: none starts beside it.
  await settleUnattachedProviderRelaySpawn(relay.chatKey)
  if (relay.attach) {
    return attachSharedProviderRelay(relay.attach, relay, relayedChild)
  }
  const front = launchProviderRelayFrontPin(relay, launch.env)
  // An agent given a front runs under its daemon start or not at all (the next send goes app-bound).
  return refuseUnrelayedFront(relay, front, await launchRelayed(launch, relay, front))
}

async function launchRelayed(
  launch: ProviderProcessLaunch,
  relay: ProviderRelayLaunch,
  front: ProviderRelayFrontPin | null
): Promise<RelayedProviderProcess | null> {
  const installed = providerRelayRoute()
  if (!installed) {
    return traceProviderRelayLaunchFallback('no relay route')
  }
  const { chatKey, markers, keep } = relay
  // Only the last run's own daemon start (or proof) says whether a second agent may start.
  const proof: { ended: ProviderRelayProvenEnd | null } = { ended: null }
  const verdict = await providerRelayRunGate(chatKey, 'gone', {
    restart: true,
    appBound: relay.appBound === true,
    endedByProof: (run) => void (proof.ended = run)
  })
  // Kept but not ours to attach (another app holds it) is as unreachable as an unanswered daemon.
  if (verdict === 'unknown' || (verdict === 'kept' && !keptProviderRelay(chatKey))) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  // A launch reattach whose kept agent ended since ends as gone, so its cut turn gets its offer.
  if (verdict === 'gone' && providerRelayRebinding(chatKey)) {
    throw new KeptProviderRelayEndedError(chatKey)
  }
  if (relay.only === 'spawn' && keptProviderRelay(chatKey)) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const kept = relay.only === 'spawn' ? null : await reattachListed(relay)
  return (
    kept ??
    withRelaySpawnAdmission(installed, async () => {
      const current = async () => connectedRelayClient(await installed.current().catch(() => null))
      // An earlier spawn of this chat's that went unanswered is settled before anything starts for it.
      await settleUnansweredSpawn(
        () => current().then((c) => c && providerRelayChannel(c)),
        chatKey
      )
      if (relay.only === 'reattach') {
        // The start that follows asks again on its own: the chat's record carries this ask's
        // admission to it, whatever the daemon lists for the old run by then.
        await markProvenRestart(chatKey, proof.ended)
        return null
      }
      const client = await current()
      // An agent given one daemon start's tool front never runs under another start.
      await refuseMovedProviderRelayFront(chatKey, front, client?.getDaemonIdentity()?.launchNonce)
      const prepared = await prepareProviderRelaySpawn(launch, client, installed.appVersion, relay)
      // Admitted on proof, not on a daemon's word: only under the daemon start that gave the proof,
      // asked again now that the rest is ready. Off that start nothing starts, in the app either:
      // read with nothing awaited before the spawn is sent, and again before a launch is handed back.
      const admitted = !proof.ended || (await provenRestartAdmitted(client, chatKey, proof.ended))
      if (!admitted || offProvenStart(client, proof.ended)) {
        throw new KeptProviderRelayUnreachableError(chatKey)
      }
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
        if (offProvenStart(client, proof.ended)) {
          throw new KeptProviderRelayUnreachableError(chatKey)
        }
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
        if (offProvenStart(client, proof.ended)) {
          throw new KeptProviderRelayUnreachableError(chatKey)
        }
        return null
      }
      track(
        relay.chatKey,
        child,
        relay.markers,
        spawned.daemonInstance ?? prepared.client.getDaemonIdentity()?.launchNonce
      )
      noteProviderRelayRunPlacement(
        relay.chatKey,
        prepared.client,
        spawned.relayId,
        spawned.daemonInstance
      )
      return { managed: relayedManagedProcess(child), child, reattached: false }
    })
  )
}
