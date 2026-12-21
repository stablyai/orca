import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  RELAY_LIST_NAMED_MAX,
  type ProviderRelayInfo
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel } from './provider-relay-channel'
import { RELAY_LIST_TIMEOUT_MS } from './provider-relay-instance-listing'

type Watch = {
  relayId: string
  changed: (info: ProviderRelayInfo | undefined) => boolean
  wake: () => void
}

type Group = { watches: Set<Watch>; resetDelay: () => void; stop: () => void }
const clients = new WeakMap<DaemonClient, Group>()

// An exited relay can advance without sending another stream event. Share one bounded read loop per client.
function observe(client: DaemonClient, instance: string): Group {
  const watches = new Set<Watch>()
  let delay = 250
  let timer: ReturnType<typeof setTimeout> | undefined
  const wakeAll = () => {
    for (const watch of watches) {
      watch.wake()
    }
  }
  const connectionChanged = () => queueMicrotask(wakeAll)
  const stopConnected = client.connectedListeners.add(connectionChanged)
  const stopDisconnected = client.onConnectionClosed(connectionChanged)
  const read = async () => {
    if (client.getDaemonIdentity()?.launchNonce !== instance) {
      wakeAll()
      return
    }
    const pending = [...watches]
    for (let i = 0; i < pending.length && watches.size; i += RELAY_LIST_NAMED_MAX) {
      const batch = pending.slice(i, i + RELAY_LIST_NAMED_MAX)
      const ids = [...new Set(batch.map((watch) => watch.relayId))]
      const result = await providerRelayChannel(client)
        .list(RELAY_LIST_TIMEOUT_MS, ids)
        .catch(() => null)
      if (!result) {
        continue
      }
      if (
        result.daemonInstance !== instance ||
        client.getDaemonIdentity()?.launchNonce !== instance
      ) {
        wakeAll()
        break
      }
      const infos = new Map(result.relays.map((info) => [info.relayId, info]))
      for (const watch of batch) {
        if (watches.has(watch) && watch.changed(infos.get(watch.relayId))) {
          watch.wake()
        }
      }
    }
  }
  const schedule = () => {
    timer = setTimeout(async () => {
      timer = undefined
      delay = Math.min(delay * 2, 30_000)
      try {
        await read()
      } finally {
        if (watches.size) {
          schedule()
        }
      }
    }, delay)
    timer.unref?.()
  }
  const resetDelay = () => {
    if (delay === 250) {
      return
    }
    delay = 250
    if (timer) {
      clearTimeout(timer)
      schedule()
    }
  }
  const stop = () => {
    clearTimeout(timer)
    stopConnected()
    stopDisconnected()
    clients.delete(client)
  }
  schedule()
  const group = { watches, resetDelay, stop }
  clients.set(client, group)
  return group
}

export function watchProviderRelayProgress(
  client: DaemonClient,
  instance: string,
  relayId: string,
  cursor: [number, number, boolean],
  wake: () => void
): () => void {
  const group = clients.get(client) ?? observe(client, instance)
  const stop = () => {
    if (group.watches.delete(watch) && !group.watches.size) {
      group.stop()
    }
  }
  const watch: Watch = {
    relayId,
    changed: (info) =>
      !info ||
      info.ackedSeq !== cursor[0] ||
      info.nextSeq !== cursor[1] ||
      (info.outputEnded === true) !== cursor[2],
    wake: () => {
      stop()
      try {
        wake()
      } catch {
        // A failed delivery wake must not strand another conversation.
      }
    }
  }
  group.watches.add(watch)
  group.resetDelay()
  return stop
}
