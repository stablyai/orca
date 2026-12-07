import {
  pluginRequest,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import { WORKER_METHODS } from '../../../../shared/plugins/workers/plugin-host-protocol'
import type { PluginWorkerLogSink } from './plugin-host-process-types'

const PLUGIN_WORKER_MAX_PENDING_EVENTS = 64
// A burst lands before IPC acks are read. Hold the rest in order; past this, drop the oldest.
const PLUGIN_WORKER_MAX_QUEUED_EVENTS = 1024

type QueuedPluginEvent = { event: PluginEventName; payload: unknown }

export type PluginWorkerEventDelivery = {
  deliver(event: PluginEventName, payload: unknown): void
  /** True when `id` completed an event. The next queued event is sent in its place. */
  acknowledge(id: number): boolean
  clear(): void
  /** Sent events still awaiting an ack, plus events waiting for a free slot. */
  size(): number
}

/** In-flight deliveries stay capped. The rest wait in order; a worker that never acks still times out. */
export function createPluginWorkerEventDelivery(options: {
  send: (message: PluginEnvelope) => void
  log: PluginWorkerLogSink
  tag: string
  eventTimeoutMs: number
  nextId: () => number
  isOpen: () => boolean
  kill: () => void
  onActivity: () => void
}): PluginWorkerEventDelivery {
  const pending = new Map<number, ReturnType<typeof setTimeout>>()
  const queued: QueuedPluginEvent[] = []
  let loggedOverflow = false

  function sendDeliverEvent(event: PluginEventName, payload: unknown): void {
    options.onActivity()
    const eventId = options.nextId()
    const timer = setTimeout(() => {
      pending.delete(eventId)
      options.log(
        'error',
        `${options.tag} ${event} did not finish within ${options.eventTimeoutMs}ms`
      )
      options.kill()
    }, options.eventTimeoutMs)
    pending.set(eventId, timer)
    options.send(pluginRequest(eventId, WORKER_METHODS.deliverEvent, { event, payload }))
  }

  function flush(): void {
    while (
      options.isOpen() &&
      queued.length > 0 &&
      pending.size < PLUGIN_WORKER_MAX_PENDING_EVENTS
    ) {
      const next = queued.shift()
      if (!next) {
        break
      }
      sendDeliverEvent(next.event, next.payload)
    }
    if (queued.length === 0) {
      loggedOverflow = false
    }
  }

  return {
    deliver(event, payload) {
      if (!options.isOpen()) {
        return
      }
      if (pending.size >= PLUGIN_WORKER_MAX_PENDING_EVENTS) {
        if (queued.length >= PLUGIN_WORKER_MAX_QUEUED_EVENTS) {
          queued.shift()
          if (!loggedOverflow) {
            loggedOverflow = true
            options.log(
              'warn',
              `${options.tag} event queue full; dropping the oldest queued event until the worker acknowledges`
            )
          }
        }
        queued.push({ event, payload })
        return
      }
      sendDeliverEvent(event, payload)
    },
    acknowledge(id) {
      clearTimeout(pending.get(id))
      if (!pending.delete(id)) {
        return false
      }
      flush()
      return true
    },
    clear() {
      for (const timer of pending.values()) {
        clearTimeout(timer)
      }
      pending.clear()
      queued.length = 0
      loggedOverflow = false
    },
    size: () => pending.size + queued.length
  }
}
