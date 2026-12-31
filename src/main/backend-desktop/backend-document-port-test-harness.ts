import type { BackendPort } from '#shared/backend/backend-port-rpc'
import type { MessagePortMain } from 'electron'

type MockBackendPort = MessagePortMain & { closed: boolean; toBackendPort(): BackendPort }
type MockRendererPort = MessagePort & { closed: boolean; toBackendPort(): BackendPort }
type MockPortPair = { backendSide: MockBackendPort; rendererSide: MockRendererPort }

export function createMockPortPair(): MockPortPair {
  const backendListeners = new Set<(event: { data: unknown }) => void>()
  const rendererListeners = new Set<(event: MessageEvent) => void>()
  const backendClose = new Set<() => void>()
  const rendererClose = new Set<() => void>()
  let closed = false

  const closeAll = (): void => {
    if (closed) {
      return
    }
    closed = true
    backendSide.closed = true
    rendererSide.closed = true
    for (const fn of Array.from(backendClose)) {
      fn()
    }
    for (const fn of Array.from(rendererClose)) {
      fn()
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal in-memory MessagePortMain double for broker tests.
  const backendSide = {
    closed: false,
    postMessage(message: unknown) {
      if (closed) {
        throw new Error('Port closed')
      }
      queueMicrotask(() => {
        if (closed) {
          return
        }
        const event = new MessageEvent('message', { data: message })
        for (const fn of Array.from(rendererListeners)) {
          fn(event)
        }
      })
    },
    start() {},
    close: closeAll,
    toBackendPort(): BackendPort {
      return {
        postMessage: (message) => backendSide.postMessage(message),
        onMessage(listener) {
          const wrapped = (event: { data: unknown }): void => listener(event.data)
          backendListeners.add(wrapped)
          return () => backendListeners.delete(wrapped)
        },
        onClose(listener) {
          backendClose.add(listener)
          return () => backendClose.delete(listener)
        },
        close: closeAll
      }
    }
  } as unknown as MockBackendPort

  const listenerMap = new WeakMap<EventListenerOrEventListenerObject, () => void>()
  const messageListenerMap = new WeakMap<
    EventListenerOrEventListenerObject,
    (event: MessageEvent) => void
  >()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal in-memory MessagePort double for preload acquisition tests.
  const rendererSide = {
    closed: false,
    postMessage(message: unknown) {
      if (closed) {
        throw new Error('Port closed')
      }
      queueMicrotask(() => {
        if (closed) {
          return
        }
        for (const fn of Array.from(backendListeners)) {
          fn({ data: message })
        }
      })
    },
    start() {},
    close: closeAll,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message' && typeof listener === 'function') {
        const wrapped = (event: MessageEvent): void => listener(event)
        messageListenerMap.set(listener, wrapped)
        rendererListeners.add(wrapped)
      }
      if (type === 'close' && typeof listener === 'function') {
        const wrapped = (): void => listener(new Event('close'))
        listenerMap.set(listener, wrapped)
        rendererClose.add(wrapped)
      }
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message') {
        const wrapped = messageListenerMap.get(listener)
        if (wrapped) {
          rendererListeners.delete(wrapped)
        }
      }
      if (type === 'close') {
        const wrapped = listenerMap.get(listener)
        if (wrapped) {
          rendererClose.delete(wrapped)
        }
      }
    },
    toBackendPort(): BackendPort {
      return {
        postMessage: (message) => rendererSide.postMessage(message),
        onMessage(listener) {
          const wrapped = (event: MessageEvent): void => listener(event.data)
          rendererListeners.add(wrapped)
          return () => rendererListeners.delete(wrapped)
        },
        onClose(listener) {
          rendererClose.add(listener)
          return () => rendererClose.delete(listener)
        },
        close: closeAll
      }
    }
  } as unknown as MockRendererPort

  return { backendSide, rendererSide }
}
