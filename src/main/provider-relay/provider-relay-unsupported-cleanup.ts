import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import type { ProviderRelayChannel } from './provider-relay-channel'

const RECENTLY_CLOSED_TTL_MS = 2_000
const MAX_RECENTLY_CLOSED_ENTRIES = 1_024

/** In-flight unsupported-relay closes coalesced per `${instance}\0${relayId}`. */
const closingRelays = new Map<string, Promise<void>>()
/** Bounded LRU of recently closed unsupported relays so reverse-ordered cleanup overlaps never duplicate closes. */
const recentlyClosedUnsupported = new Map<string, number>()

function recordRecentlyClosed(key: string, now: number): void {
  recentlyClosedUnsupported.delete(key)
  recentlyClosedUnsupported.set(key, now)
  while (recentlyClosedUnsupported.size > MAX_RECENTLY_CLOSED_ENTRIES) {
    const oldest = recentlyClosedUnsupported.keys().next().value
    if (oldest === undefined) {
      break
    }
    recentlyClosedUnsupported.delete(oldest)
  }
}

function closeUnsupportedRelay(
  channel: ProviderRelayChannel,
  instance: string,
  relayId: string
): Promise<void> {
  const key = `${instance}\0${relayId}`
  const existing = closingRelays.get(key)
  if (existing) {
    return existing
  }
  const closedAt = recentlyClosedUnsupported.get(key)
  const now = Date.now()
  if (closedAt !== undefined && closedAt <= now && now - closedAt < RECENTLY_CLOSED_TTL_MS) {
    return Promise.resolve()
  }
  const closing = channel
    .close(relayId)
    .catch(() => {})
    .then(() => {
      recordRecentlyClosed(key, Date.now())
    })
    .finally(() => {
      if (closingRelays.get(key) === closing) {
        closingRelays.delete(key)
      }
    })
  closingRelays.set(key, closing)
  return closing
}

/** Ends relays this build cannot reattach (coalesced per `${instance}\0${relayId}`) and notes idle-stopped chats. */
export async function keepListedProviderRelays(
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[],
  reattachableAgents: ReadonlySet<string>,
  idleStoppedThisRun: Set<string>
): Promise<void> {
  const newer = isNewerDaemonRelayClient(channel.client)
  for (const info of relays) {
    if (
      !newer &&
      !info.attached &&
      typeof info.agent === 'string' &&
      !reattachableAgents.has(info.agent)
    ) {
      await closeUnsupportedRelay(channel, instance, info.relayId)
      continue
    }
    if (!info.attached && info.chatKey && info.exit?.idleStopped) {
      idleStoppedThisRun.add(info.chatKey)
    }
  }
}
