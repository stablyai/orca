import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { BackendDocumentPeers } from '../backend/backend-document-peers'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST,
  type BackendDocumentAdmission,
  type BackendPortDelivery
} from '../../shared/backend/backend-service-contract'
import {
  acquireBackendPort,
  BackendPortAcquisitionError,
  type BackendPortIpcRenderer
} from '../../preload/backend/acquire-backend-port'
import { BackendDocumentPortBroker } from './backend-document-port-broker'
import type { MessagePortMain, WebContents, WebFrameMain } from 'electron'

type MockPortPair = {
  backendSide: MessagePortMain & { closed: boolean; toBackendPort(): BackendPort }
  rendererSide: MessagePort & { closed: boolean; toBackendPort(): BackendPort }
}

function createMockPortPair(): MockPortPair {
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
        for (const fn of Array.from(rendererListeners)) {
          fn({ data: message } as MessageEvent)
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
  } as unknown as MockPortPair['backendSide']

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
        rendererListeners.add(listener as (event: MessageEvent) => void)
      }
      if (type === 'close' && typeof listener === 'function') {
        rendererClose.add(listener as () => void)
      }
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message' && typeof listener === 'function') {
        rendererListeners.delete(listener as (event: MessageEvent) => void)
      }
      if (type === 'close' && typeof listener === 'function') {
        rendererClose.delete(listener as () => void)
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
  } as unknown as MockPortPair['rendererSide']

  return { backendSide, rendererSide }
}

function createFakeContents(id: number, frameToken: string) {
  const emitter = new EventEmitter()
  let destroyed = false
  const frameMessages: { channel: string; data: unknown; ports: unknown[] }[] = []
  let currentToken = frameToken

  const frame = {
    get frameToken() {
      return currentToken
    },
    postMessage(channel: string, data: unknown, ports: unknown[] = []) {
      frameMessages.push({ channel, data, ports })
      emitter.emit(`frame:${channel}`, { ports }, data)
    }
  } as unknown as WebFrameMain

  const contents = Object.assign(emitter, {
    id,
    mainFrame: frame,
    isDestroyed: () => destroyed,
    setFrameToken(next: string) {
      currentToken = next
    },
    destroy() {
      destroyed = true
      emitter.emit('destroyed')
    }
  }) as unknown as WebContents &
    EventEmitter & { setFrameToken(next: string): void; destroy(): void }

  return { contents, frame, frameMessages }
}

describe('per-document MessagePort lifecycle', () => {
  it('brokers nonce-correlated ports end-to-end and retires peers on navigation, replacement, and close', async () => {
    const incarnation = 'backend-inc-1'
    const retiredIds: string[] = []
    const peers = new BackendDocumentPeers(incarnation, async (binding, method) => ({
      docId: binding.id,
      method
    }))

    const child = {
      postMessage: vi.fn((message: BackendDocumentAdmission, ports?: MessagePortMain[]) => {
        const pairPort = ports?.[0] as unknown as MockPortPair['backendSide']
        peers.admit(message, pairPort.toBackendPort())
      })
    }

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => {
        retiredIds.push(id)
        peers.retire(id)
      },
      acquireReady: () => ({ ready: Promise.resolve(), child: child as never }),
      getCurrentChild: () => child as never,
      getIncarnation: () => incarnation,
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return {
          port1: pair.backendSide,
          port2: pair.rendererSide as unknown as MessagePortMain
        }
      }
    })

    const { contents, frame } = createFakeContents(42, 'frame-token-1')
    const ipc: BackendPortIpcRenderer = {
      invoke: (channel, token, purpose) => {
        expect(channel).toBe(BACKEND_PORT_REQUEST)
        return broker.handlePortRequest({ sender: contents, senderFrame: frame }, token, purpose)
      },
      on: (channel, listener) => contents.on(`frame:${channel}`, listener),
      removeListener: (channel, listener) => contents.off(`frame:${channel}`, listener)
    }

    const acquired = await acquireBackendPort({ ipc, purpose: 'demand' })
    expect(acquired.incarnation).toBe(incarnation)
    expect(broker.size).toBe(1)
    expect(peers.size).toBe(1)

    const rpc = new BackendPortRpc(
      (acquired.port as unknown as MockPortPair['rendererSide']).toBackendPort(),
      'renderer',
      async () => null,
      undefined,
      acquired.incarnation
    )
    const firstReply = (await rpc.call('claudeUsage:getSummary')) as {
      docId: string
      method: string
    }
    expect(firstReply.method).toBe('claudeUsage:getSummary')
    expect(peers.has(firstReply.docId)).toBe(true)

    // A frame-token swap observed on dom-ready retires the old document and closes its backend peer.
    contents.setFrameToken('frame-token-2')
    contents.emit('dom-ready')
    expect(broker.size).toBe(0)
    expect(peers.size).toBe(0)
    expect(retiredIds).toEqual([firstReply.docId])

    // Re-acquiring on the new document mints a fresh port; destroying the window retires it.
    const second = await acquireBackendPort({ ipc, purpose: 'demand' })
    expect(broker.size).toBe(1)
    expect(peers.size).toBe(1)
    contents.destroy()
    expect(broker.size).toBe(0)
    expect(peers.size).toBe(0)
    second.port.close()
  })

  it('closes surplus ports, ignores mismatched nonces, and surfaces structured acquisition errors', async () => {
    const emitter = new EventEmitter()
    const ipc: BackendPortIpcRenderer = {
      invoke: async () => 'ok',
      on: (channel, listener) => emitter.on(channel, listener),
      removeListener: (channel, listener) => emitter.off(channel, listener)
    }

    const pending = acquireBackendPort({ ipc, purpose: 'demand', nonce: 'nonce-expected' })
    const wrongPort = createMockPortPair().rendererSide
    emitter.emit(BACKEND_PORT_DELIVERY, { ports: [wrongPort] }, {
      token: 'nonce-other',
      incarnation: 'inc-1'
    } satisfies BackendPortDelivery)

    const surplusPort = createMockPortPair().rendererSide
    emitter.emit(
      BACKEND_PORT_DELIVERY,
      { ports: [surplusPort] },
      { token: 'nonce-expected', error: 'Backend failed to boot', fatal: true }
    )

    await expect(pending).rejects.toThrow(BackendPortAcquisitionError)
    await expect(pending).rejects.toMatchObject({ fatal: true })
    expect(surplusPort.closed).toBe(true)
    expect(emitter.listenerCount(BACKEND_PORT_DELIVERY)).toBe(0)
  })

  it('retires the backend peer and closes ports when frame delivery throws', async () => {
    const retiredIds: string[] = []
    const pair = createMockPortPair()
    const child = { postMessage: vi.fn() }
    const { contents, frame } = createFakeContents(7, 'frame-token-err')
    frame.postMessage = () => {
      throw new Error('Render frame was disposed')
    }

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: Promise.resolve(), child: child as never }),
      getCurrentChild: () => child as never,
      getIncarnation: () => 'inc-err',
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => ({
        port1: pair.backendSide,
        port2: pair.rendererSide as unknown as MessagePortMain
      })
    })

    await expect(
      broker.handlePortRequest(
        { sender: contents, senderFrame: frame },
        '00000000-0000-4000-8000-000000000001',
        'demand'
      )
    ).rejects.toThrow('Render frame was disposed')

    expect(pair.rendererSide.closed).toBe(true)
    expect(broker.size).toBe(0)
    expect(retiredIds).toHaveLength(1)
  })

  it('retires a throwing frame during notifyConnectionChanged and still notifies remaining windows', async () => {
    const retiredIds: string[] = []
    const child = { postMessage: vi.fn() }
    const first = createFakeContents(10, 'frame-10')
    const second = createFakeContents(11, 'frame-11')

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: Promise.resolve(), child: child as never }),
      getCurrentChild: () => child as never,
      getIncarnation: () => 'inc-notify',
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return {
          port1: pair.backendSide,
          port2: pair.rendererSide as unknown as MessagePortMain
        }
      }
    })

    await broker.handlePortRequest(
      { sender: first.contents, senderFrame: first.frame },
      '00000000-0000-4000-8000-000000000010',
      'demand'
    )
    await broker.handlePortRequest(
      { sender: second.contents, senderFrame: second.frame },
      '00000000-0000-4000-8000-000000000011',
      'demand'
    )

    first.frame.postMessage = () => {
      throw new Error('Render frame was disposed')
    }
    second.frameMessages.length = 0

    expect(() => broker.notifyConnectionChanged(false, false)).not.toThrow()
    expect(broker.size).toBe(1)
    expect(broker.has(10)).toBe(false)
    expect(broker.has(11)).toBe(true)
    expect(retiredIds).toHaveLength(1)
    expect(second.frameMessages).toEqual([
      {
        channel: 'backend:connectionChanged',
        data: { connected: false, unavailable: false },
        ports: []
      }
    ])
  })
})
