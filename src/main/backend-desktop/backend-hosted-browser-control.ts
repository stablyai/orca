import { randomUUID } from 'node:crypto'
import {
  HOSTED_BROWSER,
  type HostedCall,
  type HostedEvent
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'

type Listener = { receive(event: HostedEvent): unknown; lost(): void }
const listeners = new Map<string, Listener>()
let current: BackendPortRpc | undefined

const changes = new Set<() => void>()
export const hostedBrowserAvailability = {
  ready: () => !!current,
  watch(listener: () => void) {
    changes.add(listener)
    return () => changes.delete(listener)
  }
}

export function hostedBrowserDisconnected(control: BackendPortRpc): void {
  if (control !== current) {
    return
  }
  current = undefined
  changes.forEach((wake) => wake())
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
  changes.forEach((wake) => wake())
}

export function hostedBrowserEvent(control: BackendPortRpc, params: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private backend control port, scoped to its own handles.
  const event = params as HostedEvent
  return control === current && (listeners.get(event.id)?.receive(event) ?? false)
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
      if (!listeners.delete(id)) {
        return
      }
      try {
        await control.call(HOSTED_BROWSER, { op: 'close', id })
      } catch (error) {
        if (current === control) {
          throw error
        }
      }
    }
  }
}
