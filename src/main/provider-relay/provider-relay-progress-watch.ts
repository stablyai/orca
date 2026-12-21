import { randomUUID } from 'node:crypto'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import {
  RELAY_LIST_NAMED_MAX,
  type ProviderRelayInfo,
  type ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'

type Blocked = {
  relayId: string
  probe: (info: ProviderRelayInfo | undefined) => void
  enroll: () => Promise<boolean>
}

type Watches = {
  callbacks: Map<string, () => void>
  blocked: Map<string, Blocked>
  retry: () => void
  stop: () => void
}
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
    const blocked = new Map<string, Blocked>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let backoff = 250
    const retry = () => {
      if (!blocked.size) {
        backoff = 250
        clearTimeout(timer)
        timer = undefined
      }
      if (timer || running || !blocked.size) {
        return
      }
      timer = setTimeout(async () => {
        timer = undefined
        running = true
        try {
          const pending = [...blocked.values()]
          for (let i = 0; i < pending.length && blocked.size; i += RELAY_LIST_NAMED_MAX) {
            const batch = pending.slice(i, i + RELAY_LIST_NAMED_MAX)
            const result = await client.request<ProviderRelayListResult>('relayList', {
              relayIds: [...new Set(batch.map((watch) => watch.relayId))]
            })
            const infos = new Map(result.relays.map((info) => [info.relayId, info]))
            batch.forEach((watch) => watch.probe(infos.get(watch.relayId)))
          }
          for (const [id, watch] of blocked) {
            if (!(await watch.enroll())) {
              break
            }
            blocked.delete(id)
            backoff = 250
          }
        } catch {
          backoff = 30_000
        } finally {
          running = false
          backoff = Math.min(backoff * 2, 30_000)
          retry()
        }
      }, backoff)
      timer.unref?.()
    }
    const stopEvents = client.onEvent((event) => {
      if (jsonProperty(event, 'event') === 'relayProgress') {
        const id = jsonProperty(jsonProperty(event, 'payload'), 'watchId')
        const callback = typeof id === 'string' ? callbacks.get(id) : undefined
        if (callback) {
          queueMicrotask(callback)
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
      blocked,
      retry,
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
    owned.blocked.delete(watchId)
    owned.retry()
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
  const enroll = async (): Promise<boolean> => {
    if (stopped || !sameConnection()) {
      return true
    }
    try {
      await client.request('relayWatch', { relayId, watchId, cursor })
      return true
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Relay progress watch limit reached' &&
        sameConnection() &&
        !stopped
      ) {
        return false
      }
      if (!owned.blocked.has(watchId) && !stopped && sameConnection()) {
        throw error
      }
      if (owned.blocked.has(watchId)) {
        stop()
        wake()
      }
      return true
    }
  }
  const ready = enroll().then(
    (enrolled) => {
      if (!enrolled && !stopped && sameConnection()) {
        owned.blocked.set(watchId, {
          relayId,
          enroll,
          probe: (info) => {
            if (
              !sameConnection() ||
              !info ||
              info.ackedSeq !== cursor[0] ||
              info.nextSeq !== cursor[1] ||
              (info.outputEnded === true) !== cursor[2]
            ) {
              owned.callbacks.get(watchId)?.()
            }
          }
        })
        owned.retry()
      }
      return sameConnection() && !stopped
    },
    () => false
  )
  return { stop, ready }
}
