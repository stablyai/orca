import { assertProviderSpawnAllowed, trackHostLaunch } from '../host/host-shutdown-state'
import { isDaemonRestartInFlight } from '../daemon/providers/lifecycle/daemon-restart-state'
import * as preparedLaunch from './provider-relay-prepared-no-write'
import { connectedRelayClient } from './provider-relay-connected-client'
import { traceProviderRelayLaunchFallback } from './provider-relay-capability-fallback'
import { settleUnansweredSpawn, spawnSettlingUnanswered } from './provider-relay-unanswered-spawn'
export {
  closeDeletedChatEndedRelays,
  dropListedProviderRelay,
  stopListedDedicatedProviderRelay
} from './provider-relay-chat-drop'
import { noteRuntimeReleaseUser } from '../node-runtime/managed-runtime-release-users'
export {
  keptProviderRelaySpawnToken,
  keptRunningProviderRelayPid,
  providerRelayKeptFromLastRun,
  providerRelayChatsIdleStoppedThisRun,
  forgetProviderRelayRunVerdict,
  providerRelayRunUnknown,
  registerReattachableProviderRelayAgent
} from './provider-relay-launch-inventory'
import * as inventory from './provider-relay-launch-inventory'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
export { settleListedEndedProviderRelay } from './provider-relay-ended-settlement'
export { type KeptProviderRelay, keptProviderRelay } from './provider-relay-launch-inventory'
import * as relayRoute from './provider-relay-route'
import { providerRelayRunGate } from './provider-relay-run-liveness'
import { refuseUnprovenUnroutedRun } from './provider-relay-unrouted-gate'
import * as placement from './provider-relay-run-placements'
export {
  installProviderRelayRoute,
  listProviderRelaysAtLaunch,
  providerRelayMayKeepChat,
  providerRelayRouteInstalled,
  type ProviderRelayRoute
} from './provider-relay-route'
export {
  installProviderRelayRunGate,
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
  HAND_BACK_READER_WAIT_MS,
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
  noteKeptProviderRelayAttach,
  providerRelayRebinding
} from './provider-relay-kept-rebind'
export { KeptProviderRelayEndedError, KeptProviderRelayUnreachableError }
export { withProviderRelayRebind } from './provider-relay-kept-rebind'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { providerRelayChannel } from './provider-relay-channel'
import { providerRelayChatDurable } from './provider-relay-durability'
export { providerRelayChatDurable }
export { installProviderRelayDurability } from './provider-relay-durability'
import { prepareProviderRelaySpawn } from './provider-relay-spawn-request'
import { relayedChild } from './provider-relay-launch-child'
import { relayedManagedProcess } from './relayed-managed-process'
import * as unattached from './provider-relay-unattached-spawns'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelaySpawnAbsence } from './provider-relay-refusal'
import { readAccountNote, withAccountNote } from '../bots/github/started-github-account'
import * as frontPins from './provider-relay-front-pins'

export type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'

import { attachSharedProviderRelay } from './provider-relay-shared-attach'
import type { ProviderRelayLaunch, RelayedProviderProcess } from './provider-relay-launch'
export type { ProviderRelayLaunch, RelayedProviderProcess }

/**
 * The chat's agent kept from before this app started, attached from its last acked line. The
 * inventory row stays until the attach works or the daemon proves the agent gone; anything in
 * between refuses the start, so no second writer runs beside a kept agent.
 */
async function reattachListed(launch: ProviderRelayLaunch): Promise<RelayedProviderProcess | null> {
  const relay = inventory.keptProviderRelay(launch.chatKey)
  if (!relay) {
    return null
  }
  const { channel, info } = relay
  let [endedSince, newerRefused] = [false, false]
  const connected = (await connectedRelayClient(channel.client)) !== null
  if (
    inventory.keptProviderRelayAttachable(info, relay.reportsOutputEnded, relay.daemonInstance) &&
    connected
  ) {
    const child = relayedChild(channel, info.relayId, info.pid, launch, launch.passWhileHeld)
    noteKeptProviderRelayAttach(info.relayId)
    const attach = await child.start(info.ackedSeq).catch((error: unknown) => {
      noteKeptProviderRelayAttach(info.relayId, error)
      return null
    })
    // An agent that ended can't answer the chat's open, unless its integration opens ended ones.
    endedSince =
      (attach?.exit ?? null) !== null && !inventory.providerRelayAgentOpensEnded(info.agent)
    if (attach && !endedSince) {
      const launchNote = readAccountNote(launch.chatKey, attach.launchNote)
      child.attachResult = { ...attach, launchNote }
      inventory.forgetKeptProviderRelay(launch.chatKey, relay)
      relayOf.set(child, relay)
      placement.noteProviderRelayRunPlacement(launch.chatKey, channel.client, info.relayId)
      reattachedChildren.add(child)
      inventory.noteProviderRelayReattachedFromLastRun(launch.chatKey)
      handedBack.delete(launch.chatKey)
      carriedFor.get(child)?.take(child.attachResult?.openWork)
      track(launch.chatKey, child, launch.markers)
      const keep = async (): Promise<void> => {
        // A failed detach request still hands the agent off (as at quit); it is listed again
        // either way, so the next open reattaches it rather than starting a second agent. The
        // daemon gets back the work it tracked before this attach, so it idle-stops the agent
        // as it would have; read after the final flush, since an ack meanwhile voids it.
        const policy = () =>
          policyFor(launch.markers, child.attachSnapshot.unopenedHandBackWork(child.attachResult))
        await child.detach(policy, HAND_BACK_READER_WAIT_MS).catch(() => {})
        child.dropHeldOutput()
        if (attached.get(launch.chatKey) === child) {
          attached.delete(launch.chatKey)
        }
        inventory.rememberKeptProviderRelay(launch.chatKey, relay)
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
  placement.forgetProviderRelayRunPlacement(relay.chatKey)
  // An agent spawned for this chat whose first attach failed may still run: none starts beside it.
  await unattached.settleUnattachedProviderRelaySpawn(relay.chatKey)
  if (relay.attach) {
    return attachSharedProviderRelay(relay.attach, relay, relayedChild)
  }
  const front = frontPins.launchProviderRelayFrontPin(relay, launch.env)
  // An agent given a front runs under its daemon start or not at all (the next send goes app-bound).
  return frontPins.refuseUnrelayedFront(relay, front, await launchRelayed(launch, relay, front))
}

async function launchRelayed(
  launch: ProviderProcessLaunch,
  relay: ProviderRelayLaunch,
  front: frontPins.ProviderRelayFrontPin | null
): Promise<RelayedProviderProcess | null> {
  const installed = relayRoute.providerRelayRoute()
  if (!installed) {
    return traceProviderRelayLaunchFallback('no relay route')
  }
  const { chatKey, markers, keep } = relay
  // Only the last run's own daemon start (or proof) says whether a second agent may start.
  const verdict = await providerRelayRunGate(chatKey, 'gone')
  if (verdict === 'unknown') {
    throw new KeptProviderRelayUnreachableError(chatKey, 'unreachable')
  }
  // Kept but not ours to attach (another app holds it) is as unreachable as an unanswered daemon.
  if (verdict === 'kept' && !inventory.keptProviderRelay(chatKey)) {
    throw new KeptProviderRelayUnreachableError(chatKey, 'held-by-other')
  }
  // A launch reattach whose kept agent ended since ends as gone, so its cut turn gets its offer.
  if (verdict === 'gone' && providerRelayRebinding(chatKey)) {
    throw new KeptProviderRelayEndedError(chatKey)
  }
  if (relay.only === 'spawn' && inventory.keptProviderRelay(chatKey)) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const kept = relay.only === 'spawn' ? null : await reattachListed(relay)
  return (
    kept ??
    relayRoute.withRelaySpawnAdmission(installed, async () => {
      const current = (mode?: 'existing-only') =>
        relayRoute.currentRelaySpawnClient(installed, mode)
      // An earlier spawn of this chat's that went unanswered is settled before anything starts for it.
      await settleUnansweredSpawn(
        () => current('existing-only').then((c) => c && providerRelayChannel(c)),
        chatKey
      )
      if (relay.only === 'reattach' || !launch.cwd) {
        return null
      }
      const client = await current()
      const generation = client?.getAuthenticatedConnectionGeneration?.()
      const nonce = client?.getDaemonIdentity()?.launchNonce
      // An agent given one daemon start's tool front never runs under another start.
      await frontPins.refuseMovedProviderRelayFront(chatKey, front, nonce)
      const prepared = await prepareProviderRelaySpawn(launch, client, installed.appVersion, relay)
      if (!prepared) {
        return null
      }
      const { spec, identity: spawnedBy } = prepared
      const latest = await current()
      if (launch.beforeSpawn) {
        await launch.beforeSpawn()
      }
      const channel = providerRelayChannel(prepared.client)
      relay.assertBeforeSpawn?.()
      assertProviderSpawnAllowed()
      const check = {
        client: prepared.client,
        latest,
        instance: nonce,
        generation,
        current: () => installed.current('existing-only').catch(() => null),
        currentRoute: () => relayRoute.providerRelayRoute() === installed,
        restarting: isDaemonRestartInFlight,
        fence: spec.spawnFence
      }
      const noWrite = preparedLaunch.preparedRelayNoWrite(check)
      if (noWrite) {
        const reason = await noWrite
        preparedLaunch.assertPreparedRelayDisconnected(check)
        relay.assertBeforeSpawn?.()
        assertProviderSpawnAllowed()
        return frontPins.refuseUnrelayedFront(relay, front, null, reason)
      }
      const spawned = await trackHostLaunch(
        spawnSettlingUnanswered(
          channel,
          chatKey,
          () =>
            channel.spawn(
              spec,
              chatKey,
              policyFor(markers),
              markers.agent,
              withAccountNote(keep, spec.env),
              front?.kept
            ),
          relay.recordSpawn,
          nonce
        )
      )
      if (!('relayId' in spawned)) {
        // Its daemon holds an agent of this chat that this app never placed (a spawn whose reply
        // was lost, or another app's). Nothing starts beside it, here or in the daemon, and it is
        // not ended from here: a listing can't prove that no app is about to take it.
        if ('refused' in spawned && spawned.refused === 'chat-running') {
          const currentDaemon = prepared.client.getDaemonIdentity() ?? spawnedBy
          throw new KeptProviderRelayUnreachableError(
            chatKey,
            'unrouted',
            currentDaemon
              ? { daemonInstance: currentDaemon.launchNonce, daemonPid: currentDaemon.pid }
              : {}
          )
        }
        const refusal =
          'refused' in spawned
            ? { code: `background service ${spawned.refused}`, message: spawned.message }
            : spawned.spawnError
        return frontPins.refuseUnrelayedFront(
          relay,
          front,
          traceProviderRelayLaunchFallback(
            'relay spawn refused',
            [refusal.code, refusal.message].join(' ').trim()
          ),
          'refused' in spawned && spawned.refused === 'unavailable' ? spawned.noSpawn : undefined,
          front === null
            ? undefined
            : {
                ...refusal,
                command: launch.command,
                absence: await providerRelaySpawnAbsence(refusal, launch.command, launch.cwd)
              }
        )
      }
      await relay.recordSpawn?.(spawned.relayId, spawned.pid)
      await frontPins.refuseMovedProviderRelayFront(
        relay.chatKey,
        front,
        spawned.daemonInstance,
        () => channel.close(spawned.relayId)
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
        await unattached.endUnattachedProviderRelaySpawn(relay, channel, spawned, spawnedBy)
        return null
      }
      track(
        relay.chatKey,
        child,
        relay.markers,
        spawned.daemonInstance ?? prepared.client.getDaemonIdentity()?.launchNonce
      )
      placement.noteProviderRelayRunPlacement(
        relay.chatKey,
        prepared.client,
        spawned.relayId,
        spawned.daemonInstance
      )
      const handOff = () => {
        if (!providerRelayQuitting()) {
          return null
        }
        void child.close()
        return detachProviderRelayForQuit(relay.chatKey, null)
      }
      const onQuit = relay.markers.agent === 'claude-code' ? handOff : undefined
      return { managed: relayedManagedProcess(child, onQuit), child, reattached: false }
    })
  )
}
