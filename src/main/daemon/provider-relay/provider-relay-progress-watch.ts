import type { Socket } from 'node:net'
import type { ConnectedDaemonClient } from '../server/daemon-client-connections'
import { streamFramesFor } from '../transport/framing/daemon-stream-data-split'
import type { ProviderRelay } from './provider-relay'

type ClientWatches = {
  watches: Map<string, { relayId: string; stop: () => void }>
  pending: Set<() => void>
  drain: () => void
  clear: () => void
  detach: () => void
}
const clients = new WeakMap<Socket, ClientWatches>()
const observers = new WeakMap<ProviderRelay, Set<() => void>>()
let watchCount = 0

/** One notice per watched relay; no timer and no output work when nobody watches. */
export function watchRelayProgress(
  relays: ReadonlyMap<string, ProviderRelay>,
  client: ConnectedDaemonClient,
  payload: Record<string, unknown>
): void {
  const { relayId, watchId, cursor } = payload
  if (
    typeof relayId !== 'string' ||
    relayId.length > 128 ||
    typeof watchId !== 'string' ||
    watchId.length === 0 ||
    watchId.length > 128 ||
    (cursor !== null &&
      (!Array.isArray(cursor) ||
        cursor.length !== 3 ||
        !cursor.slice(0, 2).every((n) => Number.isSafeInteger(n) && n >= 0) ||
        typeof cursor[2] !== 'boolean'))
  ) {
    throw new Error('Invalid relay progress watch')
  }
  const control = client.controlSocket
  const stream = client.streamSocket
  let group = clients.get(control)
  if (cursor === null) {
    if (group?.watches.get(watchId)?.relayId === relayId) {
      group.watches.get(watchId)?.stop()
    }
    return
  }
  if (!stream || stream.destroyed || control.destroyed) {
    throw new Error('Relay stream unavailable')
  }
  group?.watches.get(watchId)?.stop()
  group = clients.get(control)
  if (watchCount >= 1024) {
    throw new Error('Relay progress watch limit reached')
  }
  if (!group) {
    const watches = new Map<string, { relayId: string; stop: () => void }>()
    const pending = new Set<() => void>()
    const clear = () => {
      for (const watch of watches.values()) {
        watch.stop()
      }
    }
    const drain = () => {
      for (const send of pending) {
        if (stream.writableLength > 1024 * 1024) {
          break
        }
        send()
      }
    }
    const detach = () => {
      stream.off('close', clear)
      control.off('close', clear)
      stream.off('drain', drain)
    }
    group = { watches, pending, clear, drain, detach }
    clients.set(control, group)
    stream.once('close', clear)
    control.once('close', clear)
    stream.on('drain', drain)
  }
  const owned = group
  const relay = relays.get(relayId)
  const stops = relay ? (observers.get(relay) ?? new Set<() => void>()) : undefined
  let notified = false
  let stopped = false
  const unobserve = (): void => {
    stops?.delete(changed)
    if (relay && stops?.size === 0 && observers.get(relay) === stops) {
      observers.delete(relay)
      relay.progressChanged = undefined
    }
  }
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    watchCount--
    owned.pending.delete(send)
    unobserve()
    owned.watches.delete(watchId)
    if (owned.watches.size === 0) {
      owned.detach()
      clients.delete(control)
    }
  }
  const send = (): void => {
    if (!stream.destroyed) {
      stream.write(
        streamFramesFor(client.streamFraming).control({
          type: 'event',
          event: 'relayProgress',
          sessionId: relayId,
          payload: { watchId }
        })
      )
    }
    stop()
  }
  const changed = (): void => {
    const info = relay?.info()
    if (
      notified ||
      (relays.get(relayId) === relay &&
        info &&
        info.ackedSeq === cursor[0] &&
        info.nextSeq === cursor[1] &&
        relay?.stdoutEnded === cursor[2])
    ) {
      return
    }
    notified = true
    unobserve()
    if (stream.writableLength > 1024 * 1024) {
      owned.pending.add(send)
    } else {
      send()
    }
  }
  owned.watches.set(watchId, { relayId, stop })
  watchCount++
  if (relay && stops) {
    stops.add(changed)
    observers.set(relay, stops)
    relay.progressChanged = () => {
      for (const wake of stops) {
        wake()
      }
    }
  }
  changed()
}
