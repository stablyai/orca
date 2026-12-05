import {
  forgetKeptProviderRelay,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  keptProviderRelayUnread
} from './provider-relay-launch-inventory'
import { providerRelayDeleteRunGate, providerRelayDeleteRunOf } from './provider-relay-delete-proof'
import { forgetKeptSharedToolChat } from '../runtime/agent-session/environment/shared-tool-process-callers'
import {
  sharedProviderRelayChatDropped,
  sharedProviderRelayDropped,
  sharedProviderRelayPartEnded
} from './provider-relay-shared-agents'
import { dropUnattachedProviderRelaySpawn } from './provider-relay-unattached-spawns'

/** The daemon said it closed the relay's tree; older daemons returning `{}` fail closed. */
function closedTree(reply: unknown): boolean {
  return typeof reply === 'object' && reply !== null && 'closed' in reply && reply.closed === true
}

/**
 * Awaits closing an unopened dedicated kept relay before chat deletion commits; true only once that
 * relay's own daemon start proved it gone, or the run gate proved the chat's recorded run over.
 */
export async function stopListedDedicatedProviderRelay(chatKey: string): Promise<boolean> {
  // The record's run when the delete began: every gate answer below must be about it.
  const captured = providerRelayDeleteRunOf(chatKey)
  let relay = keptProviderRelay(chatKey)
  if (!relay) {
    const verdict = await providerRelayDeleteRunGate(chatKey, captured)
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
  const listed = relay
  const { relayId } = listed.info
  // Only the start that runs the relay can answer for it, and it must be the recorded run's.
  const start = listed.daemonInstance ?? null
  if (
    start === null ||
    (captured !== null && (captured.relayId !== relayId || captured.daemon.instance !== start))
  ) {
    return false
  }
  if (sharedProviderRelayDropped(listed.info.agent)) {
    // Others ride a shared agent, so a delete never closes it: only this chat's proven part end does.
    return sharedProviderRelayPartEnded(chatKey, listed.info)
  }
  const sameStart = (): boolean => listed.channel.daemonInstance === start
  // No answer from that start (it restarted, or can't be reached): only the run gate, about the
  // recorded run, is left. A relay no run was recorded for has nothing it could answer.
  const provenByGate = async (): Promise<boolean> => {
    if (captured === null) {
      return false
    }
    forgetKeptProviderRelay(chatKey, listed)
    if ((await providerRelayDeleteRunGate(chatKey, captured)) !== 'gone') {
      return false
    }
    forgetKeptSharedToolChat(chatKey)
    forgetProviderRelayRunVerdict(chatKey)
    return true
  }
  if (!sameStart()) {
    return provenByGate()
  }
  let closeFailed = false
  const closeReply = await listed.channel.close(relayId).catch(() => {
    closeFailed = true
    return null
  })
  if (!closeFailed && !(closedTree(closeReply) && sameStart())) {
    return false
  }
  const remaining = await listed.channel.list(undefined, [relayId]).catch(() => null)
  if (!remaining || !sameStart()) {
    // A close this start confirmed, then no listing from it: unproven.
    return closeFailed ? provenByGate() : false
  }
  if (remaining.relays.some((info) => info.relayId === relayId)) {
    return false
  }
  forgetKeptSharedToolChat(chatKey)
  forgetKeptProviderRelay(chatKey, listed)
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
