import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { providerRelayAgentReattachable } from './provider-relay-agent-capabilities'
import { providerRelayLaunchClaimed } from './provider-relay-shared-agents'

/** Chats whose detached agent the daemon idle-stopped: it stops only work that had ended, so
 *  nothing of theirs was cut and restart offers leave them alone. */
const idleStoppedThisRun = new Set<string>()
type DetachedRun = { sessionId: string; instance: string; relayId: string }
let detached: DetachedRun[] | undefined = []
export function takeDetachedLaunchRuns() {
  const runs = detached
  detached = undefined
  return runs ?? []
}

/** In-flight unsupported-agent closes per `(instance, relayId)`, so concurrent asks send one close. */
const pendingUnsupportedCloses = new Map<string, Promise<void>>()

async function closeUnsupportedRelay(
  channel: ProviderRelayChannel,
  instance: string,
  relayId: string
): Promise<void> {
  const key = `${instance}\0${relayId}`
  let closing = pendingUnsupportedCloses.get(key)
  if (!closing) {
    closing = channel
      .close(relayId)
      .catch(() => {})
      .then(() => undefined)
      .finally(() => {
        if (pendingUnsupportedCloses.get(key) === closing) {
          pendingUnsupportedCloses.delete(key)
        }
      })
    pendingUnsupportedCloses.set(key, closing)
  }
  await closing
}

/**
 * A relay someone else is attached to belongs to another running app. One this build can't
 * reattach (left by a newer build on this build's daemon) is ended, so its chat recovers as today
 * and never gets a second agent beside the kept one. A newer Orca's own daemon keeps it instead:
 * its chat's run gate finds it kept and refuses with the update message.
 */
export async function keepListedProviderRelays(
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[]
): Promise<void> {
  // A newer Orca's daemon keeps its own integrations' agents for that Orca, not for this build to end.
  const newer = isNewerDaemonRelayClient(channel.client)
  for (const info of relays) {
    // A daemon from before agents were named lists none (undefined): its relays stay listed.
    if (
      !newer &&
      !info.attached &&
      !providerRelayLaunchClaimed(info.chatKey) &&
      typeof info.agent === 'string' &&
      !providerRelayAgentReattachable(info.agent)
    ) {
      await closeUnsupportedRelay(channel, instance, info.relayId)
      continue
    }
    if (detached && !info.attached && info.chatKey && !info.exit) {
      detached.push({ sessionId: info.chatKey, instance, relayId: info.relayId })
    }
    if (!info.attached && info.chatKey && info.exit?.idleStopped) {
      idleStoppedThisRun.add(info.chatKey)
    }
  }
}

export function providerRelayChatsIdleStoppedThisRun(): ReadonlySet<string> {
  return idleStoppedThisRun
}
