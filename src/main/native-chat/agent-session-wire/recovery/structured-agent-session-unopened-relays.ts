import { RELAY_LIST_NAMED_MAX } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { watchProviderRelayInstance } from '../../../provider-relay/provider-relay-instance-signals'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import * as relayCapabilities from '../../../provider-relay/provider-relay-agent-capabilities'
const POLL_MS = 300_000
type RelayRun = { instance: string; relayId: string; kept: boolean }
export type MissingRelayProbe = { retry: RelayRun; finish: () => void }
type Parked = { daemon: Daemon; relayId: string }
type Daemon = {
  instance: string
  byRelay: Map<string, Set<string>>
  kept: Set<string>
  due?: number
  unwatch: () => void
}

export function unopenedRelays(
  now: () => number,
  wake: (id: string, probe?: MissingRelayProbe) => void
) {
  const daemons = new Map<string, Daemon>()
  const probing = new Set<string>()
  const placements = new Map<string, Parked>()
  function clear(id: string): void {
    const entry = placements.get(id)
    if (!entry) {
      return
    }
    const { daemon, relayId } = entry
    placements.delete(id)
    daemon.kept.delete(id)
    const group = daemon.byRelay.get(relayId)
    if (group?.delete(id) && group.size === 0) {
      daemon.byRelay.delete(relayId)
    }
    if (!daemon.byRelay.size) {
      daemon.unwatch()
      daemons.delete(daemon.instance)
    } else if (!daemon.kept.size && daemon.due !== undefined) {
      daemon.due = Infinity
    }
  }
  async function poll(daemon: Daemon): Promise<void> {
    const deadline = now() + POLL_MS
    daemon.due = undefined
    const { instance, kept } = daemon
    try {
      const clients = await providerRelayRoute()?.all()
      const client = clients?.find((c) => c.getDaemonIdentity()?.launchNonce === instance)
      const first = kept.values().next().value
      const parked = first === undefined ? undefined : placements.get(first)
      if (!parked || first === undefined || daemons.get(instance) !== daemon) {
        return
      }
      const generation = client?.getAuthenticatedConnectionGeneration()
      if (!client || generation == null) {
        probing.add(instance)
        const retry = { instance, relayId: parked.relayId, kept: true }
        wake(first, { retry, finish: () => probing.delete(instance) })
        return
      }
      const selected = new Map<string, Parked>()
      const relayIds = new Set<string>()
      for (const id of kept) {
        const entry = placements.get(id)
        if (entry && (relayIds.size < RELAY_LIST_NAMED_MAX || relayIds.has(entry.relayId))) {
          selected.set(id, entry)
          relayIds.add(entry.relayId)
        }
      }
      for (const id of selected.keys()) {
        kept.delete(id)
        kept.add(id)
      }
      const reply = await providerRelayChannel(client).list(1_500, [...relayIds])
      const sameStart = (reply.daemonInstance ?? instance) === instance
      if (!sameStart || client.getAuthenticatedConnectionGeneration() !== generation) {
        return
      }
      const active = reply.relays.filter(
        (info) =>
          relayCapabilities.keptProviderRelayOutstanding(info) ||
          relayCapabilities.keptProviderRelayAttachable(
            info,
            reply.closesFinishedRelays === true,
            instance
          )
      )
      const present = new Set(active.map(({ relayId }) => relayId))
      selected.forEach((entry, id) => {
        if (placements.get(id) === entry && !present.has(entry.relayId)) {
          wake(id)
        }
      })
    } catch {
      // The deadline below keeps lookup failures eligible for retry.
    } finally {
      daemon.due = kept.size ? deadline : Infinity
    }
  }
  return {
    park(id: string, instance: string, relayId: string, poll: boolean): void {
      clear(id)
      let daemon = daemons.get(instance)
      if (!daemon) {
        const byRelay = new Map<string, Set<string>>()
        const wakeAll = () => byRelay.forEach((group) => group.forEach((id) => wake(id)))
        const wakeRelay = (relayId?: string) =>
          relayId === undefined ? wakeAll() : byRelay.get(relayId)?.forEach((id) => wake(id))
        const stops = [
          watchProviderRelayInstance(instance, wakeRelay),
          watchProviderRelayInstance(instance, wakeRelay, 'kept')
        ]
        daemon = {
          instance,
          byRelay,
          kept: new Set(),
          due: Infinity,
          unwatch: () => stops.forEach((stop) => stop())
        }
        daemons.set(instance, daemon)
      }
      const group = daemon.byRelay.get(relayId) ?? new Set()
      group.add(id)
      daemon.byRelay.set(relayId, group)
      placements.set(id, { daemon, relayId })
      if (poll) {
        daemon.kept.add(id)
        if (daemon.due === Infinity) {
          daemon.due = now() + POLL_MS
        }
      }
    },
    tick(): void {
      const at = now()
      daemons.forEach((daemon, start) => {
        if ((daemon.due ?? Infinity) > at) {
          return
        }
        if (probing.has(start)) {
          daemon.due = at + POLL_MS
        } else {
          void poll(daemon)
        }
      })
    },
    clear,
    dispose: () => placements.forEach((_daemon, id) => clear(id))
  }
}
