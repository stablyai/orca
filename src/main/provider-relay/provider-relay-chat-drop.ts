import {
  forgetKeptProviderRelay,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  keptProviderRelayUnread
} from './provider-relay-launch-inventory'
import {
  providerRelayDeleteRunCurrent,
  providerRelayDeleteRunGate,
  providerRelayDeleteRunOf,
  type ProviderRelayDeleteRun
} from './provider-relay-delete-proof'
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
    if (!providerRelayDeleteRunCurrent(chatKey, captured)) {
      return false
    }
    if (verdict === 'gone') {
      if (keptProviderRelay(chatKey)) {
        return false
      }
      forgetKeptSharedToolChat(chatKey)
      forgetProviderRelayRunVerdict(chatKey)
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
  // With no recorded run, retries can keep refusing once the pool hands back a shared row and loses its proof.
  const stopped = sharedProviderRelayDropped(listed.info.agent)
    ? listed.channel.daemonInstance === start &&
      sharedProviderRelayPartEnded(chatKey, listed.info, start, captured)
    : await dedicatedRelayStopped(chatKey, listed, start, captured)
  const current = keptProviderRelay(chatKey)
  if (
    !stopped ||
    (current && current !== listed) ||
    !providerRelayDeleteRunCurrent(chatKey, captured)
  ) {
    return false
  }
  forgetKeptSharedToolChat(chatKey)
  forgetKeptProviderRelay(chatKey, listed)
  forgetProviderRelayRunVerdict(chatKey)
  return true
}

async function dedicatedRelayStopped(
  chatKey: string,
  { channel, info: { relayId } }: NonNullable<ReturnType<typeof keptProviderRelay>>,
  start: string,
  captured: ProviderRelayDeleteRun | null
): Promise<boolean> {
  const sameStart = (): boolean => channel.daemonInstance === start
  // An unrecorded row on a restarted or unreachable daemon has no same-start proof a retry can use.
  const provenByGate = async (): Promise<boolean> =>
    captured !== null && (await providerRelayDeleteRunGate(chatKey, captured)) === 'gone'
  if (!sameStart()) {
    return provenByGate()
  }
  let closeFailed = false
  const closeReply = await channel.close(relayId).catch(() => {
    closeFailed = true
    return null
  })
  if (!closeFailed && !closedTree(closeReply)) {
    return false
  }
  if (closeFailed && captured === null) {
    return false
  }
  if (!sameStart()) {
    return closeFailed ? provenByGate() : false
  }
  const remaining = await channel.list(undefined, [relayId]).catch(() => null)
  if (
    !remaining ||
    !sameStart() ||
    (remaining.daemonInstance !== undefined && remaining.daemonInstance !== start)
  ) {
    return closeFailed ? provenByGate() : false
  }
  return !remaining.relays.some((info) => info.relayId === relayId)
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
