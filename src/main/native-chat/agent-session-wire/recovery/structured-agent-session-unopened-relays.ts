import { RELAY_LIST_NAMED_MAX } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { watchProviderRelayInstance } from '../../../provider-relay/provider-relay-instance-signals'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import {
  keptProviderRelayOutstanding,
  keptProviderRelayAttachable
} from '../../../provider-relay/provider-relay-agent-capabilities'
import type { AgentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'

const POLL_MS = 300_000
const WAIT_MS = 1_500

type Placement = Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
type Parked = { relayId: string; kept: boolean }
type Daemon = {
  instance: string
  ids: Map<string, Parked>
  due: number
  polling: boolean
  unwatch: () => void
}

export function unopenedRelays(now: () => number, wake: (id: string) => void) {
  const daemons = new Map<string, Daemon>()
  const placements = new Map<string, Daemon>()

  function clear(id: string): void {
    const daemon = placements.get(id)
    if (!daemon) {
      return
    }
    placements.delete(id)
    daemon.ids.delete(id)
    if (daemon.ids.size === 0) {
      daemon.unwatch()
      daemons.delete(daemon.instance)
    } else if (![...daemon.ids.values()].some(({ kept }) => kept)) {
      daemon.due = Infinity
    }
  }

  async function poll(daemon: Daemon): Promise<void> {
    daemon.polling = true
    daemon.due = now() + POLL_MS
    const { ids, instance } = daemon
    const selected = new Map<string, Parked>()
    const relayIds = new Set<string>()
    for (const [id, entry] of ids) {
      if (entry.kept && (relayIds.size < RELAY_LIST_NAMED_MAX || relayIds.has(entry.relayId))) {
        selected.set(id, entry)
        relayIds.add(entry.relayId)
      }
    }
    for (const [id, entry] of selected) {
      ids.delete(id)
      ids.set(id, entry)
    }
    try {
      const clients = await providerRelayRoute()?.all()
      const client = clients?.find((c) => c.getDaemonIdentity()?.launchNonce === instance)
      const generation = client?.getAuthenticatedConnectionGeneration()
      if (!client || generation == null || daemons.get(instance) !== daemon) {
        return
      }
      const reply = await providerRelayChannel(client).list(WAIT_MS, [...relayIds])
      if (
        (reply.daemonInstance ?? instance) !== instance ||
        client.getAuthenticatedConnectionGeneration() !== generation
      ) {
        return
      }
      const active = reply.relays.filter(
        (info) =>
          keptProviderRelayOutstanding(info) ||
          keptProviderRelayAttachable(info, reply.closesFinishedRelays === true, instance)
      )
      const kept = new Set(active.map(({ relayId }) => relayId))
      for (const [id, entry] of selected) {
        if (ids.get(id) === entry && !kept.has(entry.relayId)) {
          wake(id)
        }
      }
    } catch {
      // An unavailable listing is no evidence that a run ended.
    } finally {
      daemon.polling = false
    }
  }

  return {
    park(id: string, placement: Placement, kept: boolean): void {
      clear(id)
      const instance = placement.daemon.instance
      let daemon = daemons.get(instance)
      if (!daemon) {
        const ids = new Map<string, Parked>()
        daemon = {
          instance,
          ids,
          due: Infinity,
          polling: false,
          unwatch: watchProviderRelayInstance(instance, (relayId) => {
            for (const [chat, entry] of ids) {
              if (relayId === undefined || relayId === entry.relayId) {
                wake(chat)
              }
            }
          })
        }
        daemons.set(instance, daemon)
      }
      daemon.ids.set(id, { relayId: placement.relayId, kept })
      placements.set(id, daemon)
      // Unattached clients lack guaranteed exit notifications, even when a front is serving.
      if (kept && daemon.due === Infinity) {
        daemon.due = now() + POLL_MS
      }
    },
    tick(): void {
      const at = now()
      daemons.forEach((daemon) => {
        if (!daemon.polling && daemon.due <= at) {
          void poll(daemon)
        }
      })
    },
    clear,
    dispose: () => placements.forEach((_daemon, id) => clear(id))
  }
}
