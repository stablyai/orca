import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { providerRelayAgentReattachable } from './provider-relay-agent-capabilities'
import { saveProviderRelayIdleStopped } from './provider-relay-placed-records'
import {
  providerRelayAgentShared,
  providerRelayLaunchClaimed
} from './provider-relay-shared-agents'

/** Chats whose detached agent the daemon idle-stopped: it stops only work that had ended, so
 *  nothing of theirs was cut and restart offers leave them alone. */
const idleStoppedThisRun = new Set<string>()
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

const releasing = new Set<string>()

/** An idle-stopped shared server still listed keeps its daemon running for a day after an update. */
async function releaseIdleStoppedServer(
  channel: ProviderRelayChannel,
  instance: string,
  info: ProviderRelayInfo
): Promise<void> {
  const key = `${instance}\0${info.relayId}`
  if (releasing.has(key)) {
    return
  }
  releasing.add(key)
  try {
    if (
      (await saveProviderRelayIdleStopped(instance, info.relayId)) &&
      channel.daemonInstance === instance
    ) {
      await channel.close(info.relayId)
    }
  } catch {
    // Still listed, so the next listing tries again.
  } finally {
    releasing.delete(key)
  }
}

/**
 * A relay someone else is attached to belongs to another running app. One this build can't
 * reattach (left by a newer build on this build's daemon) is asked to end, so its chat is not
 * stuck with it. A newer Orca's own daemon keeps it instead: its chat's run gate finds
 * it kept and refuses with the update message.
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
      idleStoppedThisRun.add(info.chatKey)
    }
    if (
      !newer &&
      !info.attached &&
      info.exit?.idleStopped &&
      !info.exit.capStopped &&
      info.outputEnded &&
      providerRelayAgentShared(info.agent)
    ) {
      void releaseIdleStoppedServer(channel, instance, info)
    }
  }
}

export function providerRelayChatsIdleStoppedThisRun(): ReadonlySet<string> {
  return idleStoppedThisRun
}
