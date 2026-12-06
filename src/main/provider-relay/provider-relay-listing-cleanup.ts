import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { providerRelayAgentReattachable } from './provider-relay-agent-capabilities'
import { providerRelayLaunchClaimed } from './provider-relay-shared-agents'

/** Detached agents the daemon idle-stopped, by chat and relay: it stops only work that had ended,
 *  so nothing of that run was cut and restart offers leave it alone. */
const idleStoppedThisRun = new Map<string, Set<string>>()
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
    if (!info.attached && info.chatKey && info.exit?.idleStopped) {
      const stopped = idleStoppedThisRun.get(info.chatKey) ?? new Set<string>()
      stopped.add(info.relayId)
      idleStoppedThisRun.set(info.chatKey, stopped)
    }
  }
}

/**
 * The daemon idle-stopped this chat's detached agent, by its exact relay: an earlier run's relay
 * the daemon still lists says nothing about how the chat's last run ended.
 */
export function providerRelayRunIdleStoppedThisRun(chatKey: string, relayId: string): boolean {
  return idleStoppedThisRun.get(chatKey)?.has(relayId) === true
}
