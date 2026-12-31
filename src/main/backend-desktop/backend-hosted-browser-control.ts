import { randomUUID } from 'node:crypto'
import {
  HOSTED_BROWSER,
  type HostedCall,
  type HostedPages,
  type HostedPageChange,
  type HostedEvent
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'

type Listener = { receive(event: HostedEvent): unknown; lost(): void }
const listeners = new Map<string, Listener>()
let current: BackendPortRpc | undefined

const availabilityListeners = new Set<() => void>()
export const hostedBrowserAvailability = {
  ready: () => !!current,
  watch(listener: () => void) {
    availabilityListeners.add(listener)
    return () => availabilityListeners.delete(listener)
  }
}

export function hostedBrowserDisconnected(control: BackendPortRpc): void {
  if (control !== current) {
    return
  }
  current = undefined
  sending = false
  changes.clear()
  clearTimeout(retry)
  retry = undefined
  availabilityListeners.forEach((wake) => wake())
  const previous = [...listeners.values()]
  listeners.clear()
  for (const listener of previous) {
    listener.lost()
  }
}

export function hostedBrowserReady(control: BackendPortRpc): void {
  if (current && current !== control) {
    hostedBrowserDisconnected(current)
  }
  current = control
  availabilityListeners.forEach((wake) => wake())
  full = true
  if (readPages) {
    publishPages()
  }
}

let readPages: (() => HostedPages) | undefined
let full = true
let sending = false
const changes = new Map<string, HostedPageChange>()
let queued = false
let retry: ReturnType<typeof setTimeout> | undefined
export function hostedPagesChanged(read: () => HostedPages, change?: HostedPageChange): void {
  readPages = read
  if (!change) {
    full = true
  } else if (current && !full) {
    changes.set(JSON.stringify([change[0], change[1]]), change)
  }
  if (!current || queued || sending) {
    return
  }
  queued = true
  queueMicrotask(() => {
    queued = false
    publishPages()
  })
}

function publishPages() {
  const control = current
  if (!control || !readPages || sending || (!full && !changes.size)) {
    return
  }
  clearTimeout(retry)
  retry = undefined
  const message = full
    ? { op: 'pages', ...readPages() }
    : { op: 'changes', changes: [...changes.values()] }
  changes.clear()
  full = false
  sending = true
  const sent = () => {
    if (current === control) {
      sending = false
      publishPages()
    }
  }
  void control.call(HOSTED_BROWSER, message).then(sent, () => {
    // A saturated control port can refuse a publication even while the core stays up.
    if (current === control && !retry) {
      sending = false
      full = true
      retry = setTimeout(publishPages, 1000)
      retry.unref?.()
    }
  })
}

export function hostedBrowserEvent(control: BackendPortRpc, params: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private backend control port, scoped to its own handles.
  const event = params as HostedEvent
  if (control !== current) {
    return false
  }
  return listeners.get(event.id)?.receive(event) ?? false
}

function disconnected() {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', 'Browser host disconnected')
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never
export function openHostedHandle(listener: Listener) {
  const control = current
  if (!control) {
    throw disconnected()
  }
  const id = randomUUID()
  listeners.set(id, listener)
  const live = () => current === control && listeners.has(id)
  return {
    live,
    async call<T>(request: WithoutId<HostedCall>): Promise<T> {
      if (!live()) {
        throw disconnected()
      }
      const result = await control
        .call(HOSTED_BROWSER, { ...request, id })
        .catch((error: unknown) => {
          throw live() ? error : disconnected()
        })
      if (!live()) {
        throw disconnected()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private socket service answers the matching operation.
      return result as T
    },
    async close() {
      if (!live()) {
        return
      }
      listeners.delete(id)
      await control.call(HOSTED_BROWSER, { op: 'close', id })
    }
  }
}
