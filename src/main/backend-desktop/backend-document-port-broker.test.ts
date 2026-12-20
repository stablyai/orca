import { BACKEND_DOCUMENT_RPC_LIMITS } from '../../shared/backend/backend-runtime-contract'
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
import type { MessagePortMain, UtilityProcess, WebContents, WebFrameMain } from 'electron'

type MockBackendPort = MessagePortMain & { closed: boolean; toBackendPort(): BackendPort }
type MockRendererPort = MessagePort & { closed: boolean; toBackendPort(): BackendPort }
type MockPortPair = { backendSide: MockBackendPort; rendererSide: MockRendererPort }

function toMessagePortMain(port: unknown): MessagePortMain {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double implements the MessagePortMain methods exercised by BackendDocumentPortBroker.
  return port as MessagePortMain
}

function toUtilityChild(child: {
  postMessage: (message: BackendDocumentAdmission, ports?: MessagePortMain[]) => void
}): UtilityProcess {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Broker only invokes postMessage on the child handle.
  return child as unknown as UtilityProcess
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

function createFakeContents(id: number, frameToken: string) {
  const emitter = new EventEmitter()
  let destroyed = false
  const frameMessages: { channel: string; data: unknown; ports: unknown[] }[] = []
  let currentToken = frameToken

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal WebFrameMain test double exposing frameToken and postMessage.
  const frame = {
    get frameToken() {
      return currentToken
    },
    postMessage(channel: string, data: unknown, ports: unknown[] = []) {
      frameMessages.push({ channel, data, ports })
      emitter.emit(`frame:${channel}`, { ports }, data)
    }
  } as unknown as WebFrameMain

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal WebContents EventEmitter test double for broker lifecycle tests.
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

function hasToBackendPort(value: unknown): value is { toBackendPort(): BackendPort } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toBackendPort' in value &&
    typeof value.toBackendPort === 'function'
  )
}

function isDocReply(value: unknown): value is { docId: string; method: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'docId' in value &&
    typeof value.docId === 'string' &&
    'method' in value &&
    typeof value.method === 'string'
  )
}

describe('per-document MessagePort lifecycle', () => {
  it.each([false, true])('retires after reload and close (crash: %s)', async (crash) => {
    const incarnation = 'backend-inc-1'
    const retiredIds: string[] = []
    const reasons: string[] = []
    const peers = new BackendDocumentPeers(incarnation, async (binding, method) => ({
      docId: binding.id,
      method
    }))

    const child = toUtilityChild({
      postMessage: vi.fn((message: BackendDocumentAdmission, ports?: MessagePortMain[]) => {
        const pairPort = ports?.[0]
        if (!hasToBackendPort(pairPort)) {
          throw new Error('Expected mock backend port.')
        }
        peers.admit(message, pairPort.toBackendPort())
      })
    })

    const broker = new BackendDocumentPortBroker({
      tracksTerminalWindows: true,
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id, reason) => {
        reasons.push(reason)
        retiredIds.push(id)
        peers.retire(id, reason)
      },
      acquireReady: () => ({ ready: Promise.resolve(), child }),
      getCurrentChild: () => child,
      getIncarnation: () => incarnation,
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        webContentsId: event.sender.id,
        windowKey: 'main',
        trust: 'full',
        isRegistered: () => true,
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return { port1: pair.backendSide, port2: toMessagePortMain(pair.rendererSide) }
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

    if (!hasToBackendPort(acquired.port)) {
      throw new Error('Expected mock renderer port.')
    }
    const rpc = new BackendPortRpc(
      acquired.port.toBackendPort(),
      'renderer',
      async () => null,
      undefined,
      acquired.incarnation
    )
    const firstReply = await rpc.call('claudeUsage:getSummary')
    if (!isDocReply(firstReply)) {
      throw new Error('Expected document reply payload.')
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
    peers.retire(firstReply.docId, 'replaced')
    expect(peers.size).toBe(1)
    if (crash) {
      contents.emit('render-process-gone')
      expect(broker.size).toBe(0)
      expect(peers.size).toBe(0)
    }
    contents.destroy()
    expect(reasons).toEqual(crash ? ['replaced', 'replaced', 'closed'] : ['replaced', 'closed'])
    if (crash) {
      expect(retiredIds[2]).toBe(retiredIds[1])
    }
    expect(contents.listenerCount('destroyed')).toBe(0)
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
    const child = toUtilityChild({ postMessage: vi.fn() })
    const { contents, frame } = createFakeContents(7, 'frame-token-err')
    frame.postMessage = () => {
      throw new Error('Render frame was disposed')
    }

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: Promise.resolve(), child }),
      getCurrentChild: () => child,
      getIncarnation: () => 'inc-err',
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        webContentsId: event.sender.id,
        windowKey: 'main',
        trust: 'full',
        isRegistered: () => true,
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => ({
        port1: pair.backendSide,
        port2: toMessagePortMain(pair.rendererSide)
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

  it('retires the document when a recovery request finds the backend not ready', async () => {
    const retiredIds: string[] = []
    const child = toUtilityChild({ postMessage: vi.fn() })
    const { contents, frame } = createFakeContents(8, 'frame-token-recovery')

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: null, child }),
      getCurrentChild: () => child,
      getIncarnation: () => undefined,
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        webContentsId: event.sender.id,
        windowKey: 'main',
        trust: 'full',
        isRegistered: () => true,
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return { port1: pair.backendSide, port2: toMessagePortMain(pair.rendererSide) }
      }
    })

    await expect(
      broker.handlePortRequest(
        { sender: contents, senderFrame: frame },
        '00000000-0000-4000-8000-000000000008',
        'recovery'
      )
    ).rejects.toThrow('Usage is unavailable')

    expect(broker.size).toBe(0)
    expect(retiredIds).toHaveLength(1)
  })

  it('retires the document when the backend child disappears before delivery', async () => {
    const retiredIds: string[] = []
    const { contents, frame } = createFakeContents(9, 'frame-token-no-child')

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: Promise.resolve(), child: null }),
      getCurrentChild: () => null,
      getIncarnation: () => 'inc-no-child',
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        webContentsId: event.sender.id,
        windowKey: 'main',
        trust: 'full',
        isRegistered: () => true,
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return { port1: pair.backendSide, port2: toMessagePortMain(pair.rendererSide) }
      }
    })

    await expect(
      broker.handlePortRequest(
        { sender: contents, senderFrame: frame },
        '00000000-0000-4000-8000-000000000009',
        'demand'
      )
    ).rejects.toThrow('The document was replaced before Orca connected.')

    expect(broker.size).toBe(0)
    expect(retiredIds).toHaveLength(1)
  })

  it('retires a throwing frame during notifyConnectionChanged and still notifies remaining windows', async () => {
    const retiredIds: string[] = []
    const child = toUtilityChild({ postMessage: vi.fn() })
    const first = createFakeContents(10, 'frame-10')
    const second = createFakeContents(11, 'frame-11')

    const broker = new BackendDocumentPortBroker({
      isDesiredRunning: () => true,
      onActivity: () => {},
      onDocumentRetired: (id) => retiredIds.push(id),
      acquireReady: () => ({ ready: Promise.resolve(), child }),
      getCurrentChild: () => child,
      getIncarnation: () => 'inc-notify',
      admitRequest: (event, token, purpose) => ({
        sender: event.sender,
        senderFrame: event.senderFrame!,
        role: 'main',
        webContentsId: event.sender.id,
        windowKey: 'main',
        trust: 'full',
        isRegistered: () => true,
        token: String(token),
        purpose: purpose === 'recovery' ? 'recovery' : 'demand'
      }),
      createMessageChannel: () => {
        const pair = createMockPortPair()
        return { port1: pair.backendSide, port2: toMessagePortMain(pair.rendererSide) }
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

function openDocument(role: 'main' | 'popout' | 'space', runtime = true) {
  const pair = createMockPortPair()
  const received: string[] = []
  const retired: [string, string][] = []
  const peers = new BackendDocumentPeers('one', async (_binding, method) => method, undefined, {
    invoke: async (_binding, method) => method,
    onRetire: (binding, reason) => retired.push([binding.id, reason]),
    onStream: (_binding, frame) => received.push(frame.c)
  })
  const document = {
    id: crypto.randomUUID(),
    webContentsId: 1,
    windowKey: 'key',
    role,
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

it.each(['replaced', 'closed'] as const)(
  'retires the owner once with the explicit %s reason',
  (reason) => {
    const { peers, document, port, retired } = openDocument('main')
    peers.retire(document.id, reason)
    port.close()
    peers.closeAll()
    expect(retired).toEqual([[document.id, reason]])
  }
)

it('cleans up a disconnected owner before late retirement and spares its successor', () => {
  const { peers, document, port, retired } = openDocument('main')
  port.close()
  expect(retired).toEqual([[document.id, 'replaced']])
  const successor = { ...document, id: crypto.randomUUID() }
  const pair = createMockPortPair()
  expect(
    peers.admit(
      { type: 'client', incarnation: 'one', document: successor },
      pair.backendSide.toBackendPort(),
      true
    )
  ).toBe(true)
  peers.retire(document.id, 'closed')
  expect(peers.has(successor.id)).toBe(true)
  expect(pair.rendererSide.closed).toBe(false)
  peers.closeAll()
  peers.retire(successor.id, 'replaced')
  expect(retired).toEqual([
    [document.id, 'replaced'],
    [successor.id, 'closed']
  ])
})

it('keeps terminal and preview requests live during saturated usage and one-way writes', async () => {
  const { port, rpc, received } = openDocument('main')
  const usage = Array.from({ length: 32 }, () => rpc.call('claudeUsage:getSummary'))
  const overflow = expect(rpc.call('claudeUsage:getSummary')).rejects.toThrow('Too many usage')
  for (let i = 0; i < 2048; i++) {
    port.postMessage({ t: 'pty', c: 'pty:write', p: i })
  }
  const terminal = rpc.call('pty:writeAccepted')
  const preview = rpc.call('terminalPreview:connect')
  await Promise.all([...usage, overflow])
  await expect(terminal).resolves.toBe('pty:writeAccepted')
  await expect(preview).resolves.toBe('terminalPreview:connect')
  expect(received).toHaveLength(2048)
  rpc.close()
})

it.each(['popout', 'space'] as const)('restricts %s documents on both paths', async (role) => {
  const { port, rpc, received, peers } = openDocument(role)
  await expect(rpc.call('pty:writeAccepted')).rejects.toThrow('not available')
  const preview = rpc.call('terminalPreview:connect')
  await (role === 'space'
    ? expect(preview).rejects.toThrow('not available')
    : expect(preview).resolves.toBe('terminalPreview:connect'))
  await expect(rpc.call('claudeUsage:getSummary')).resolves.toBe('claudeUsage:getSummary')
  port.postMessage({ t: 'pty', c: 'pty:write' })
  await Promise.resolve()
  expect(peers.size).toBe(0)
  expect(received).toEqual([])
})

it.each([
  { t: 'pty', c: 'pty:data' },
  { t: 'tp', c: 'pty:write' },
  { t: 'pty', c: 'pty:unknown' },
  { t: 'pty', c: 1 },
  { t: 'pty', c: 'pty:write', ack: '1' }
])('rejects malformed or misdirected frames %o', async (frame) => {
  const { port, received, peers, retired, document } = openDocument('main')
  port.postMessage(frame)
  await Promise.resolve()
  expect(retired).toEqual([[document.id, 'replaced']])
  peers.retire(document.id, 'closed')
  expect(retired).toHaveLength(1)
  expect(peers.size).toBe(0)
  expect(received).toEqual([])
})

it('keeps usage-only peers and space documents isolated from preview streams', async () => {
  for (const { port, received, peers } of [openDocument('main', false), openDocument('space')]) {
    port.postMessage({ t: 'tp', c: 'terminalPreview:ack' })
    await Promise.resolve()
    expect(peers.size).toBe(0)
    expect(received).toEqual([])
  }
})

it('shares an acquisition and announces only a new backend incarnation', async () => {
  const ipc = new EventEmitter()
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  vi.doMock('../../shared/backend/desktop-core-owner-switch', () => ({
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  let incarnation = 'one'
  const received: string[][] = []
  const ports: MockBackendPort[] = []
  vi.doMock('../../preload/backend/acquire-backend-port', () => ({
    acquireBackendPort: async () => {
      const pair = createMockPortPair()
      ports.push(pair.backendSide)
      const frames: string[] = []
      received.push(frames)
      const peers = new BackendDocumentPeers(
        incarnation,
        async (_binding, method) => {
          frames.push(method)
          return method
        },
        undefined,
        {
          onStream: (_binding, frame) => frames.push(frame.c),
          invoke: async (_binding, method) => {
            frames.push(method)
            return method
          }
        }
      )
      peers.admit(
        {
          type: 'client',
          incarnation,
          document: {
            id: crypto.randomUUID(),
            role: 'main',
            trust: 'full',
            windowKey: 'main',
            webContentsId: 1
          }
        },
        pair.backendSide.toBackendPort(),
        true
      )
      return { port: pair.rendererSide, incarnation }
    }
  }))
  const client = await import('../../preload/usage/backend-port-client')
  const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
  const { terminalPreviewApi } = await import('../../preload/api/terminal/terminal-preview-bridge')
  const offData = terminalPreviewApi.onData(() => {})
  const recovered = Promise.withResolvers<void>()
  const previewResets: string[] = []
  const offPreview = terminalPreviewApi.onDeliveryChanged?.((available) => {
    if (available) {
      previewResets.push(incarnation)
      recovered.resolve()
    }
  })
  const unsubscribe = ptyApi.onData(() => {})
  expect(ptyApi.getPtyDataListenerCount()).toBe(1)
  ptyApi.rendererDispatcherReady()
  const resets: string[] = []
  const offReset = ptyApi.onDeliveryReset?.(() => resets.push(incarnation))
  const restarts: string[] = []
  const off = client.onReconnected(() => restarts.push(incarnation))
  const exercisePort = async (): Promise<void> => {
    await expect(
      Promise.all([
        client.backendUsageTransport.invoke('claudeUsage:getSummary'),
        client.invokeDirect('pty:writeAccepted')
      ])
    ).resolves.toEqual(['claudeUsage:getSummary', 'pty:writeAccepted'])
    await terminalPreviewApi.ack('a', 1)
  }
  await exercisePort()
  ports[0]!.close()
  await recovered.promise
  await exercisePort()
  ipc.emit('backend:connectionChanged', {}, { connected: false })
  incarnation = 'two'
  ipc.emit('backend:connectionChanged', {}, { connected: true })
  await exercisePort()
  offData()
  ports.at(-1)?.close()
  expect(received.map((frames) => frames.at(-1))).toEqual(Array(3).fill('terminalPreview:ack'))
  unsubscribe()
  expect(ptyApi.getPtyDataListenerCount()).toBe(0)
  expect(received.map((frames) => frames[0])).toEqual(Array(3).fill('pty:rendererDispatcherReady'))
  expect(ports).toHaveLength(3)
  expect(resets).toEqual(['one', 'two'])
  expect(restarts).toEqual(['two'])
  expect(previewResets).toEqual(['one', 'two'])
  offPreview?.()
  offReset?.()
  off()
})

it('refuses disconnected input and old delivery reports and probes only outstanding work', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  const pair = createMockPortPair()
  const ipc = Object.assign(new EventEmitter(), { send: vi.fn() })
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  vi.doMock('../../shared/backend/desktop-core-owner-switch', () => ({
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock('../../preload/backend/acquire-backend-port', () => ({
    acquireBackendPort: async () => ({ port: pair.rendererSide, incarnation: 'one' })
  }))
  try {
    const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
    const frames: unknown[] = []
    pair.backendSide.toBackendPort().onMessage((frame) => frames.push(frame))
    const refused: string[] = []
    const off = ptyApi.onWriteUnavailable(({ id }) => refused.push(id))
    const offData = ptyApi.onData(() => {})
    ptyApi.write('a', 'secret', 'driving')
    expect(refused).toEqual(['a'])
    await expect(
      ptyApi.reportRendererDeliveryState({
        processedCharsByPty: { a: 100000 },
        receivedCharsByPty: { a: 100000 }
      })
    ).rejects.toThrow('disconnected')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(frames).toEqual([])
    const pending = ptyApi.writeAccepted('a', 'x', 'driving')
    await vi.advanceTimersByTimeAsync(35_000)
    expect(frames).toEqual([
      expect.objectContaining({ method: 'pty:writeAccepted' }),
      expect.objectContaining({ ping: expect.any(String) })
    ])
    expect(ipc.send).toHaveBeenCalledOnce()
    offData()
    off()
    pair.backendSide.close()
    await expect(pending).rejects.toThrow()
  } finally {
    pair.backendSide.close()
    vi.useRealTimers()
  }
})
