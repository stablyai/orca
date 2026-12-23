import { providerRelayInstanceClient } from './provider-relay-instance-signals'
import { providerRelayChannel } from './provider-relay-channel'
import { providerRelayRoute } from './provider-relay-route'
import {
  forgetKeptProviderRelay,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  type KeptProviderRelay,
  keptProviderRelayUnread
} from './provider-relay-launch-inventory'
import { providerRelayRunGate } from './provider-relay-run-liveness'
import { forgetKeptSharedToolChat } from '../runtime/agent-session/environment/shared-tool-process-callers'
import {
  providerRelayAttachedByOther,
  sharedProviderRelayChatDropped,
  sharedProviderRelayDropped
} from './provider-relay-shared-agents'
import { dropUnattachedProviderRelaySpawn } from './provider-relay-unattached-spawns'

/** Awaits closing an unopened dedicated kept relay before chat deletion commits. */
export async function stopListedDedicatedProviderRelay(chatKey: string): Promise<boolean> {
  let relay = keptProviderRelay(chatKey)
  if (!relay) {
    const verdict = await providerRelayRunGate(chatKey, 'gone', { requireTreeCloseProof: true })
    if (verdict === 'gone') {
      return true
    }
    if (verdict !== 'kept') {
      return false
    }
    relay = keptProviderRelay(chatKey)
    if (!relay) {
      return false
    }
  }
  if (sharedProviderRelayDropped(relay.info.agent)) {
    return true
  }
  return closeDedicatedRelay(chatKey, relay)
}

/** A launch snapshot can predate another attachment or the agent's final output. */
export async function stopInheritedRelay(chatKey: string, instance: string, relayId: string) {
  const route = providerRelayRoute()
  const client = route && (await providerRelayInstanceClient(route.all, instance, 3000))
  if (!client) {
    return false
  }
  const channel = providerRelayChannel(client)
  const listed = await channel.list(undefined, [relayId])
  if (listed.daemonInstance !== instance || channel.daemonInstance !== instance) {
    return false
  }
  const info = listed.relays.find((row) => row.relayId === relayId)
  if (!info || info.exit !== null) {
    return !info?.treeCloseUnproven
  }
  if (
    info.chatKey !== chatKey ||
    sharedProviderRelayDropped(info.agent) ||
    providerRelayAttachedByOther(info, channel.isBound(relayId))
  ) {
    return false
  }
  return closeDedicatedRelay(chatKey, { channel, info }, instance)
}

async function closeDedicatedRelay(chatKey: string, relay: KeptProviderRelay, expected?: string) {
  let closeResult: unknown
  let closeFailed = false
  try {
    closeResult = await relay.channel.close(relay.info.relayId)
  } catch {
    closeFailed = true
  }
  if (!closeFailed) {
    // Require explicit affirmative tree-close proof; older daemons returning `{}` fail closed.
    if (
      typeof closeResult !== 'object' ||
      closeResult === null ||
      !('closed' in closeResult) ||
      closeResult.closed !== true
    ) {
      return false
    }
  }
  const remaining = await relay.channel.list(undefined, [relay.info.relayId]).catch(() => null)
  if (
    expected &&
    (remaining?.daemonInstance !== expected || relay.channel.daemonInstance !== expected)
  ) {
    return false
  }
  if (!remaining) {
    if (!closeFailed) {
      return false
    }
    // Stale snapshot against a restarted/unreachable daemon: drop stale row and re-ask the run gate.
    forgetKeptProviderRelay(chatKey, relay)
    const verdict = await providerRelayRunGate(chatKey, 'gone', { requireTreeCloseProof: true })
    if (verdict !== 'gone') {
      return false
    }
    forgetKeptSharedToolChat(chatKey)
    forgetProviderRelayRunVerdict(chatKey)
    return true
  }
  const stillListed = remaining.relays.find((info) => info.relayId === relay.info.relayId)
  if (stillListed) {
    return false
  }
  forgetKeptSharedToolChat(chatKey)
  forgetKeptProviderRelay(chatKey, relay)
  forgetProviderRelayRunVerdict(chatKey)
  return true
}

/** Ended relays found at launch are dropped once their chat cold-resumes. */
/** `keepUnread`: output no app took stays with the daemon (it expires there); a deleted chat drops it. */
export function dropListedProviderRelay(chatKey: string, keepUnread = false): void {
  if (!keepUnread) {
    forgetProviderRelayRunVerdict(chatKey)
    dropUnattachedProviderRelaySpawn(chatKey)
  }
  const relay = keptProviderRelay(chatKey)
  if (!relay && !keepUnread) {
    // Its part of a shared agent, attached here or not yet, goes too.
    sharedProviderRelayChatDropped(chatKey)
  }
  if (relay) {
    // Its agent goes, so the shared-tool caller its daemon start kept for it goes too.
    forgetKeptSharedToolChat(chatKey)
    forgetKeptProviderRelay(chatKey, relay)
    const shared = sharedProviderRelayDropped(relay.info.agent)
    if (shared) {
      // Other chats still ride it: only this chat's part goes.
      shared(chatKey, relay)
    } else if (!keepUnread || !keptProviderRelayUnread(relay.info)) {
      void relay.channel.close(relay.info.relayId).catch(() => {})
    }
  }
}
