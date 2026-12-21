import { randomUUID } from 'node:crypto'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'

type Watches = { callbacks: Map<string, () => void>; stop: () => void }
const clients = new WeakMap<DaemonClient, Watches>()

export function watchProviderRelayProgress(
  client: DaemonClient,
  relayId: string,
  cursor: [number, number, boolean],
  wake: () => void
): { stop: () => void; ready: Promise<boolean> } {
  const instance = client.getDaemonIdentity()?.launchNonce
  const generation = client.getAuthenticatedConnectionGeneration()
  const watchId = randomUUID()
  let watches = clients.get(client)
  if (!watches) {
    const callbacks = new Map<string, () => void>()
    const stopEvents = client.onEvent((event) => {
      if (jsonProperty(event, 'event') === 'relayProgress') {
        const id = jsonProperty(jsonProperty(event, 'payload'), 'watchId')
        if (typeof id === 'string') {
          const callback = callbacks.get(id)
          if (callback) {
            queueMicrotask(callback)
          }
        }
      }
    })
    const connected = () => {
      for (const callback of callbacks.values()) {
        queueMicrotask(callback)
      }
    }
    const stopConnected = client.connectedListeners.add(connected)
    const stopDisconnected = client.onConnectionClosed(connected)
    watches = {
      callbacks,
      stop: () => {
        stopEvents()
        stopConnected()
        stopDisconnected()
      }
    }
    clients.set(client, watches)
  }
  const owned = watches
  let stopped = false
  const sameConnection = () =>
    client.getDaemonIdentity()?.launchNonce === instance &&
    client.getAuthenticatedConnectionGeneration() === generation
  const stop = (cancel = true): void => {
    if (stopped) {
      return
    }
    stopped = true
    owned.callbacks.delete(watchId)
    if (owned.callbacks.size === 0) {
      owned.stop()
      clients.delete(client)
    }
    if (cancel && sameConnection()) {
      void client.request('relayWatch', { relayId, watchId, cursor: null }).catch(() => {})
    }
  }
  owned.callbacks.set(watchId, () => {
    if (stopped) {
      return
    }
    stop(false)
    wake()
  })
  const ready = client.request('relayWatch', { relayId, watchId, cursor }).then(
    () => sameConnection() && !stopped,
    () => false
  )
  return { stop, ready }
}
