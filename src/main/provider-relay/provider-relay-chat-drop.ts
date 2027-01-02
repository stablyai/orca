import {
  forgetKeptProviderRelay,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  keptProviderRelayUnread
} from './provider-relay-launch-inventory'
import { providerRelayChannel } from './provider-relay-channel'
import { providerRelayRoute } from './provider-relay-route'
import { providerRelayRunGate } from './provider-relay-run-liveness'
import { forgetKeptSharedToolChat } from '../runtime/agent-session/environment/shared-tool-process-callers'
import {
  providerRelayAgentShared,
  sharedProviderRelayChatDropped,
  sharedProviderRelayDropped
} from './provider-relay-shared-agents'
import { dropUnattachedProviderRelaySpawn } from './provider-relay-unattached-spawns'

/** Awaits closing an unopened dedicated kept relay before chat deletion commits. */
export async function stopListedDedicatedProviderRelay(
  chatKey: string,
  shouldStop?: () => boolean
): Promise<boolean> {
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
  if (shouldStop && !shouldStop()) {
    return false
  }
  if (sharedProviderRelayDropped(relay.info.agent)) {
    return true
  }
  let closeResult: unknown
  let closeFailed = false
  try {
    closeResult = await relay.channel.close(relay.info.relayId)
  } catch {
    closeFailed = true
  }
  // Require explicit affirmative tree-close proof; older daemons returning `{}` fail closed.
  if (
    !closeFailed &&
    (typeof closeResult !== 'object' ||
      closeResult === null ||
      !('closed' in closeResult) ||
      closeResult.closed !== true)
  ) {
    return false
  }
  const remaining = await relay.channel.list(undefined, [relay.info.relayId]).catch(() => null)
  if (!remaining) {
    if (!closeFailed) {
      return false
    }
    // Restarted or unreachable daemon: the row stays until the gate proves the end, so a retry finds it.
    const verdict = await providerRelayRunGate(chatKey, 'gone', { requireTreeCloseProof: true })
    if (verdict !== 'gone') {
      return false
    }
    forgetKeptSharedToolChat(chatKey)
    forgetKeptProviderRelay(chatKey, relay)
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

/** Ended agents of a deleted chat's earlier runs: no record names them, but unread output keeps their daemon up. */
export async function closeDeletedChatEndedRelays(chatKeys: readonly string[]): Promise<void> {
  const clients = (await providerRelayRoute()?.all()) ?? []
  await Promise.allSettled(
    clients.map(async (client) => {
      const identity = client.isConnected() ? client.getDaemonIdentity() : null
      if (!identity?.providerRelay) {
        return
      }
      const channel = providerRelayChannel(client)
      const reply = await channel.listChats(chatKeys)
      if (reply.daemonInstance !== identity.launchNonce) {
        return
      }
      const ended = reply.relays.filter(
        (info) =>
          chatKeys.includes(info.chatKey) &&
          info.exit !== null &&
          !info.attached &&
          !providerRelayAgentShared(info.agent)
      )
      for (const info of ended) {
        if (channel.daemonInstance !== identity.launchNonce) {
          return
        }
        await channel.close(info.relayId).catch(() => {})
      }
    })
  )
}
