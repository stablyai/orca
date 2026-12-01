import {
  forgetKeptProviderRelay,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  keptProviderRelayUnread
} from './provider-relay-launch-inventory'
import { forgetKeptSharedToolChat } from '../runtime/agent-session/environment/shared-tool-process-callers'
import {
  sharedProviderRelayChatDropped,
  sharedProviderRelayDropped
} from './provider-relay-shared-agents'
import { dropUnattachedProviderRelaySpawn } from './provider-relay-unattached-spawns'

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
