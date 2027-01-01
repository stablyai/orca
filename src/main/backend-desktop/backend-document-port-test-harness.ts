import type { MessagePortMain } from 'electron'
import { expect } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import { BACKEND_DOCUMENT_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import { BackendDocumentPeers } from '../backend/backend-document-peers'

type MockBackendPort = MessagePortMain & { closed: boolean; toBackendPort(): BackendPort }
type MockRendererPort = MessagePort & { closed: boolean; toBackendPort(): BackendPort }
type MockPortPair = { backendSide: MockBackendPort; rendererSide: MockRendererPort }

export function createMockPortPair(): MockPortPair {
  const backendListeners = new Set<(event: { data: unknown; ports?: MessagePort[] }) => void>()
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
          const wrapped = (event: { data: unknown; ports?: MessagePort[] }): void =>
            listener(event.data, event.ports)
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
    postMessage(message: unknown, ports?: MessagePort[]) {
      if (closed) {
        throw new Error('Port closed')
      }
      queueMicrotask(() => {
        if (closed) {
          return
        }
        for (const fn of Array.from(backendListeners)) {
          fn({ data: message, ports })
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
        postMessage: (message, transfer) =>
          rendererSide.postMessage(message, transfer ? [transfer] : []),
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

export function openDocument(role: 'main' | 'popout' | 'space', runtime = true) {
  const pair = createMockPortPair()
  const received: string[] = []
  const retired: [string, string][] = []
  const peers = new BackendDocumentPeers(
    'one',
    async (_binding, method, params) => (method === 'runtime-ipc.invoke' ? params : method),
    undefined,
    {
      invoke: async (_binding, method) => method,
      onRetire: (binding, reason) => retired.push([binding.id, reason]),
      onStream: (_binding, frame) => received.push(frame.c)
    }
  )
  const document = {
    id: crypto.randomUUID(),
    webContentsId: 1,
    windowKey: 'key',
    documentId: 'page',
    role,
    kind: role === 'main' ? 'main' : role === 'space' ? 'space' : 'dashboard',
    windowId: 10,
    trust: role === 'main' ? 'full' : 'companion'
  }
  expect(
    peers.admit(
      { type: 'client', incarnation: 'one', document },
      pair.backendSide.toBackendPort(),
      runtime
    )
  ).toBe(true)
  const port = pair.rendererSide.toBackendPort()
  const rpc = new BackendPortRpc(port, 'renderer', async () => null, undefined, 'one', {
    limits: BACKEND_DOCUMENT_RPC_LIMITS
  })
  return { port, rpc, received, peers, retired, document }
}
