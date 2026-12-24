import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import type { PluginWorkerEventDelivery } from './plugin-host-process-types'

const PLUGIN_WORKER_MAX_IN_FLIGHT_EVENTS = 64
// Why: acks land on a later turn, so a startup or status burst queues; only a far larger backlog
// means the worker stopped keeping up.
const PLUGIN_WORKER_MAX_QUEUED_EVENTS = 1024

/** One worker's event deliveries: a bounded window awaits acks, later events wait in order. */
export function createPluginWorkerEventWindow(options: {
  timeoutMs: number
  nextId: () => number
  send: (id: number, event: PluginEventName, payload: unknown) => void
  /** The worker is hung or cannot keep up. */
  kill: (reason: string) => void
}) {
  const inFlight = new Map<number, ReturnType<typeof setTimeout>>()
  const queued: { event: PluginEventName; payload: unknown; canDeliver: () => boolean }[] = []

  function send(
    event: PluginEventName,
    payload: unknown,
    canDeliver: () => boolean
  ): 'sent' | 'skipped' {
    // Consent can change during activation or while waiting for an acknowledgement.
    if (!canDeliver()) {
      return 'skipped'
    }
    const id = options.nextId()
    const timer = setTimeout(() => {
      inFlight.delete(id)
      options.kill(`${event} did not finish within ${options.timeoutMs}ms`)
    }, options.timeoutMs)
    inFlight.set(id, timer)
    options.send(id, event, payload)
    return 'sent'
  }

  function sendQueued(): void {
    while (inFlight.size < PLUGIN_WORKER_MAX_IN_FLIGHT_EVENTS) {
      const next = queued.shift()
      if (!next) {
        return
      }
      send(next.event, next.payload, next.canDeliver)
    }
  }

  return {
    deliver(
      event: PluginEventName,
      payload: unknown,
      canDeliver: () => boolean
    ): PluginWorkerEventDelivery {
      if (queued.length === 0 && inFlight.size < PLUGIN_WORKER_MAX_IN_FLIGHT_EVENTS) {
        return send(event, payload, canDeliver)
      }
      if (queued.length >= PLUGIN_WORKER_MAX_QUEUED_EVENTS) {
        options.kill('exceeded the pending event limit')
        return 'skipped'
      }
      queued.push({ event, payload, canDeliver })
      return 'queued'
    },
    /** Whether `id` was an event delivery; its slot goes to the next queued event. */
    settle(id: number): boolean {
      const timer = inFlight.get(id)
      if (timer === undefined) {
        return false
      }
      clearTimeout(timer)
      inFlight.delete(id)
      sendQueued()
      return true
    },
    inFlightCount: () => inFlight.size,
    clear(): void {
      for (const timer of inFlight.values()) {
        clearTimeout(timer)
      }
      inFlight.clear()
      queued.length = 0
    }
  }
}
