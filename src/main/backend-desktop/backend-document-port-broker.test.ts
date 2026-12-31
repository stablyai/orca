import { BackendDocumentDelivery, serverStreamEndpoint } from '../backend/backend-document-delivery'
import { setupDriverWriteHarness } from '../ipc/pty/delivery/pty-window-holder-test-harness'
import { serverSubscriptionControls } from '../ipc/runtime-environments/subscriptions/runtime-environment-binary-payload'
import { isDocumentRuntimeMethod } from '#shared/rpc-contract/document-runtime-methods'
import { BACKEND_DOCUMENT_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import { EventEmitter } from 'node:events'
import { MessageChannel, type MessagePort as NodeMessagePort } from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import { BackendDocumentPeers } from '../backend/backend-document-peers'
import { BackendDocumentSenderLifecycle } from '../backend/backend-document-sender-lifecycle'
import { requestTerminalTabCloseFromRenderer } from '../window/renderer-relays/terminal-tab-close-request-relay'
import {
  createBackendCoreIpcHost,
  createBackendSyntheticSenderRegistry
} from '../backend/backend-core-ipc-host'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_REQUEST,
  type BackendDocumentAdmission
} from '#shared/backend/backend-service-contract'
import {
  acquireBackendPort,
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
        kind: 'main',
        windowId: event.sender.id,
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
})

function openDocument(role: 'main' | 'popout' | 'space', runtime = true) {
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

it('rejects and closes ports smuggled on an unrelated call or a companion start', async () => {
  for (const role of ['main', 'popout'] as const) {
    const { rpc } = openDocument(role)
    const transfer = createMockPortPair().rendererSide
    const channel = role === 'main' ? 'git:status' : 'speech:startDictation'
    // Force the transfer through the wait queue as well as immediate delivery.
    const busy =
      role === 'main'
        ? Array.from({ length: 256 }, () =>
            rpc.call('runtime-ipc.invoke', { channel: 'git:status', args: [] })
          )
        : []
    const call = rpc.call('runtime-ipc.invoke', { channel, args: [] }, undefined, { transfer })
    await expect(call).rejects.toThrow('Invalid document port transfer')
    await Promise.all(busy)
    expect(transfer.closed).toBe(true)
    rpc.close()
  }
})

it('admits only window Git calls and binds them to the page main admitted', async () => {
  const { rpc } = openDocument('main')
  const invoke = (channel: string) =>
    rpc.call('runtime-ipc.invoke', {
      channel,
      args: [],
      senderId: 0,
      senderWindow: { windowKey: 'other' },
      documentId: 'other'
    })
  for (const channel of ['desktop:core', 'windowHost:core', 'app:stageBeforeUnloadCheckpoint']) {
    await expect(invoke(channel)).rejects.toThrow('not available')
  }
  await expect(invoke('git:status')).resolves.toEqual({
    channel: 'git:status',
    args: [],
    senderId: 1,
    documentId: 'page',
    senderWindow: { windowKey: 'key', kind: 'main', windowId: 10 }
  })
  rpc.close()
})

it('keeps unlisted runtime writes off the disposable document port', async () => {
  const { rpc } = openDocument('main')
  const request = { method: 'future.save', subscriptionId: 'desktop-1' }
  for (const method of ['runtime-call.dispatch', 'runtime-subscribe.start']) {
    expect(isDocumentRuntimeMethod(method, request.method)).toBe(false)
    await expect(rpc.call(method, request)).rejects.toThrow('not available')
  }
  rpc.close()
})

it.each(['popout', 'space'] as const)('restricts %s documents on both paths', async (role) => {
  const { port, rpc, received, peers } = openDocument(role)
  await expect(rpc.call('runtime-ipc.invoke', { channel: 'git:status', args: [] })).rejects.toThrow(
    'not available'
  )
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

function mockPtyPorts() {
  vi.resetModules()
  vi.useFakeTimers()
  const pair = createMockPortPair()
  const replacement = createMockPortPair()
  let current = pair
  const ipc = Object.assign(new EventEmitter(), { send: vi.fn() })
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  vi.doMock(import('#shared/backend/desktop-core-owner-switch'), async (importOriginal) => ({
    ...(await importOriginal()),
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock(import('../../preload/backend/acquire-backend-port'), async (importOriginal) => ({
    ...(await importOriginal()),
    acquireBackendPort: async () => ({
      port: current.rendererSide,
      incarnation: current === pair ? 'one' : 'two'
    })
  }))
  return {
    pair,
    replacement,
    ipc,
    replace: () => {
      current = replacement
    }
  }
}

it('blocks a broken preview command and reports the next loss without a full terminal stream', async () => {
  const { pair, replacement, ipc, replace } = mockPtyPorts()
  try {
    const { terminalPreviewApi } =
      await import('../../preload/api/terminal/terminal-preview-bridge')
    const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
    const off = terminalPreviewApi.onData(() => {})
    await vi.advanceTimersByTimeAsync(0)
    replace()
    ipc.emit('backend:connectionChanged', {}, { connected: false })
    expect(ptyApi.refuseUnboundInput?.('t', 'missing')).toBe(true)
    ipc.emit('backend:connectionChanged', {}, { connected: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(ptyApi.refuseLineSuffix?.('t', 'suffix')).toBe(true)
    expect(ptyApi.refuseLineSuffix?.('t', '\r')).toBe(true)
    ipc.emit('backend:connectionChanged', {}, { connected: false })
    expect(ptyApi.refuseUnboundInput?.('t', 'second')).toBe(true)
    off()
  } finally {
    pair.backendSide.close()
    replacement.backendSide.close()
    vi.useRealTimers()
  }
})

it('keeps typing in order after a phone refuses a key, Escape or paste and hands back control', async () => {
  const { pair, replacement } = mockPtyPorts()
  const { ipc, main, fakeProvider, admission, setDriver, cleanup } = setupDriverWriteHarness(
    't',
    'mobile'
  )
  const peers = new BackendDocumentPeers('one', async () => false, undefined, {
    onAdmit: (_b, send) => void (main.webContents.send = (c, p) => void send({ t: 'pty', c, p })),
    onStream: (_b, f) => {
      if (f.t === 'pty') {
        ipc.emitFrom(main.webContents, f.c, f.p)
      }
    },
    invoke: async (_b, m, p) => ipc.invokeFrom(main.webContents, m, p)
  })
  try {
    expect(peers.admit(admission, pair.backendSide.toBackendPort(), true)).toBe(true)
    const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
    const lost: string[] = []
    const off = ptyApi.onDroppedReconnectInput?.((ids) => lost.push(...ids))
    const offData = ptyApi.onData(() => {})
    await vi.advanceTimersByTimeAsync(0)
    ptyApi.write('t', 'x', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    setDriver('desktop')
    ptyApi.write('t', 'fresh', 'driving')
    ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(fakeProvider.writes.map((w) => w.data)).toEqual(['fresh', '\r'])
    expect(lost).toEqual([])
    setDriver('mobile')
    await expect(ptyApi.writeAccepted('t', '\x1b', 'driving')).resolves.toBe(false)
    await expect(ptyApi.writeAccepted('t', 'pasted text', 'driving')).resolves.toBe(false)
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', {
        id: 't',
        data: 'v',
        inputKind: 'driving',
        requireWriteSettlement: 'typing'
      })
    ).toBe(false)
    setDriver('desktop')
    ptyApi.write('t', 'after-paste', 'driving')
    ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(fakeProvider.writes.map((w) => w.data)).toEqual(['fresh', '\r', 'after-paste', '\r'])
    expect(lost).toEqual([])
    fakeProvider.state.refuseWrites = true
    await expect(ptyApi.writeAccepted('t', 'drop', 'driving')).resolves.toBe(false)
    expect(lost).toEqual(['t'])
    offData()
    off?.()
  } finally {
    peers.closeAll()
    cleanup()
    pair.backendSide.close()
    replacement.backendSide.close()
    vi.useRealTimers()
  }
})

it('refuses disconnected input and old delivery reports and probes only outstanding work', async () => {
  const { pair, replacement, ipc, replace } = mockPtyPorts()
  try {
    const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
    const frames: unknown[] = []
    pair.backendSide.toBackendPort().onMessage((frame) => frames.push(frame))
    const refused: string[] = []
    const off = ptyApi.onDroppedReconnectInput?.((ids) => refused.push(...ids))
    const offData = ptyApi.onData(() => {})
    ptyApi.write('a', 'secret', 'driving')
    expect(refused).toEqual([])
    await expect(
      ptyApi.reportRendererDeliveryState({
        processedCharsByPty: { a: 100000 },
        receivedCharsByPty: { a: 100000 }
      })
    ).rejects.toThrow('disconnected')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(refused).toEqual(['a'])
    expect(frames).toEqual([])
    const pending = ptyApi.writeAccepted('a', 'x', 'driving')
    await vi.advanceTimersByTimeAsync(35_000)
    expect(frames).toEqual([
      expect.objectContaining({ method: 'pty:writeAccepted' }),
      expect.objectContaining({ ping: expect.any(String) })
    ])
    expect(ipc.send).toHaveBeenCalledOnce()
    ptyApi.write('b', 'lost', 'driving')
    ptyApi.write('moved', 'late', 'driving')
    ptyApi.write('c', 'confirmed', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    const confirmed = frames.at(-1)
    expect(confirmed).toMatchObject({ c: 'pty:write', p: { id: 'c', seq: 1 } })
    pair.backendSide.postMessage({
      t: 'pty',
      c: 'pty:inputSettled',
      p: { id: 'c', seq: 1, ok: true }
    })
    await vi.advanceTimersByTimeAsync(0)
    pair.backendSide.postMessage({ t: 'pty', c: 'pty:detached', p: { id: 'moved' } })
    pair.backendSide.postMessage({
      t: 'pty',
      c: 'pty:inputSettled',
      p: { id: 'moved', seq: 1, ok: false }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(refused).toEqual(['a', 'moved'])
    replace()
    const replay: unknown[] = []
    replacement.backendSide.toBackendPort().onMessage((frame) => replay.push(frame))
    pair.backendSide.close()
    await expect(pending).rejects.toThrow()
    ptyApi.write('b', 'middle', 'driving')
    ipc.emit('backend:connectionChanged', {}, { connected: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(refused).toEqual(['a', 'moved', 'a', 'b'])
    ptyApi.write('b', 'end', 'driving')
    ptyApi.write('b', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(replay).toEqual([])
    ptyApi.write('b', 'whole\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(replay).toMatchObject([{ p: { id: 'b', data: 'whole\r' } }])
    expect(refused).toEqual(['a', 'moved', 'a', 'b'])
    offData()
    off?.()
    replacement.backendSide.close()
  } finally {
    pair.backendSide.close()
    vi.useRealTimers()
  }
})

function wrapNodePort(port: NodeMessagePort): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose: (listener) => {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  }
}

it('finishes a write posted before retirement once, waits on stop, and bounds missed closes', async () => {
  let push!: () => boolean
  const writes: { docId: string; kind: string; windowId: number; params: unknown }[] = []
  const retired: [string, string][] = []
  const writeStarted = Promise.withResolvers<void>()
  const writeGate = Promise.withResolvers<void>()

  const peers = new BackendDocumentPeers(
    'inc-drain',
    async (binding, method, params) => {
      if (method === 'claudeUsage:setEnabled') {
        writes.push({ docId: binding.id, kind: binding.kind, windowId: binding.windowId, params })
        writeStarted.resolve()
        await writeGate.promise
      }
      return true
    },
    undefined,
    {
      invoke: async (_binding, method) => method,
      onAdmit: (_binding, sendFrame) => {
        push = () => sendFrame({ t: 'pty', c: 'pty:data', p: 'x' })
      },
      onRetire: (binding, reason) => retired.push([binding.id, reason]),
      onStream: () => {}
    },
    5_000
  )

  const doc = {
    id: crypto.randomUUID(),
    role: 'main' as const,
    kind: 'project' as const,
    windowId: 7,
    webContentsId: 42,
    windowKey: 'win-2',
    trust: 'full' as const
  }
  // Reject mismatched role/kind identity before admitting a valid secondary window.
  const badChannel = new MessageChannel()
  expect(
    peers.admit(
      {
        type: 'client',
        incarnation: 'inc-drain',
        document: { ...doc, kind: 'dashboard' }
      },
      wrapNodePort(badChannel.port1),
      true
    )
  ).toBe(false)
  badChannel.port2.close()

  const channel = new MessageChannel()
  expect(
    peers.admit(
      { type: 'client', incarnation: 'inc-drain', document: doc },
      wrapNodePort(channel.port1),
      true
    )
  ).toBe(true)

  expect(push()).toBe(true)
  // Post a write and retire before the backend reads it, then close the renderer side like a reload.
  channel.port2.postMessage({
    id: 'write-1',
    method: 'claudeUsage:setEnabled',
    params: { enabled: true }
  })
  peers.retire(doc.id, 'replaced')
  expect(peers.size).toBe(0)
  expect(peers.drainingSize).toBe(1)
  expect(retired).toEqual([[doc.id, 'replaced']])
  expect(push()).toBe(false)
  channel.port2.close()

  await writeStarted.promise
  let drainDone = false
  const draining = peers.drainAll(1_000).then(() => {
    drainDone = true
  })
  await Promise.resolve()
  expect(drainDone).toBe(false)
  writeGate.resolve()
  await draining
  expect(drainDone).toBe(true)
  expect(peers.drainingSize).toBe(0)
  expect(writes).toEqual([
    { docId: doc.id, kind: 'project', windowId: 7, params: { enabled: true } }
  ])

  // Missed close event: a remote port that never closes is force-closed within the stop deadline.
  const stuck = createMockPortPair()
  const stuckDoc = { ...doc, id: crypto.randomUUID() }
  expect(
    peers.admit(
      { type: 'client', incarnation: 'inc-drain', document: stuckDoc },
      stuck.backendSide.toBackendPort(),
      true
    )
  ).toBe(true)
  vi.useFakeTimers()
  try {
    const stopping = peers.drainAll(40)
    await vi.advanceTimersByTimeAsync(39)
    expect(stuck.rendererSide.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(stuck.rendererSide.closed).toBe(true)
    await stopping
    expect(peers.drainingSize).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('preserves a page across port loss and releases its sender in either close order', async () => {
  const senders = createBackendSyntheticSenderRegistry()
  const host = createBackendCoreIpcHost()
  const pages = new BackendDocumentSenderLifecycle((id) => {
    senders.cleanup(id)
    host.cleanupSender(id)
  })
  const port = {
    id: 'first',
    documentId: 'A',
    webContentsId: 1,
    windowKey: 'main',
    role: 'main',
    kind: 'main',
    windowId: 1,
    trust: 'full',
    incarnation: 'one'
  } as const
  const call = { senderId: 1, documentId: 'A', channel: 'nativeChat:subscribe' }
  pages.open(1, 'A')
  pages.authorize(call)
  const original = senders.get(1)
  const win = { isDestroyed: () => false, webContents: host.windowSenders.get(1) }
  const pending = requestTerminalTabCloseFromRenderer(win, 'tab', host.registrar)
  expect(pages.admit(port)).toBe(true)
  pages.retire(port)
  const replacement = { ...port, id: 'second' }
  expect(pages.admit(replacement)).toBe(true)
  expect(senders.get(1)).toBe(original)
  expect(host.windowSenders.get(1)).toBe(win.webContents)
  pages.retire(replacement)
  pages.authorize(call)
  pages.close(1, 'A')
  await expect(pending).rejects.toThrow('renderer_unavailable')
  expect(original.isDestroyed()).toBe(true)
  pages.open(1, 'B')
  const next = senders.get(1)
  expect(() => pages.authorize(call)).toThrow('ended')
  expect(pages.authorize({ ...call, channel: 'fs:writeFile' })).toMatchObject({ senderId: 0 })
  expect(pages.admit(port)).toBe(false)
  expect(next.isDestroyed()).toBe(false)
  const last = { ...port, id: 'third', documentId: 'B' }
  expect(pages.admit(last)).toBe(true)
  pages.close(1, 'B')
  pages.retire(last)
  expect(pages.admit(last)).toBe(false)
  expect(pages.current(1)).toBeUndefined()
  expect(senders.count()).toBe(0)
})

it('retires server output and keeps the replacement page out of the old stream', () => {
  const events: unknown[] = []
  const first = new BackendDocumentDelivery((frame) => !!events.push(frame.p))
  const old = serverStreamEndpoint(first, 'stream')
  const replacement = new BackendDocumentDelivery(() => true)
  const next = serverStreamEndpoint(replacement, 'stream')
  const controls = serverSubscriptionControls({
    pendingSubscriptions: new Map(),
    remoteRuntimeSubscriptions: new Map([
      [
        'stream',
        {
          ownerWebContentsId: old.hostId,
          environmentId: 'server',
          requestId: 'request',
          setupController: new AbortController(),
          disposeRendererLifetime() {},
          notifyClosed() {},
          sendBinary: () => true,
          close() {}
        }
      ]
    ])
  })
  const input = { subscriptionId: 'stream', bytes: new Uint8Array([65]) }
  expect(controls.sendBinaryToOwnedSubscription(old.hostId, input)).toBe(true)
  expect(controls.sendBinaryToOwnedSubscription(next.hostId, input)).toBe(false)
  expect(controls.unsubscribe(next.hostId, 'stream').unsubscribed).toBe(false)
  old.send('runtimeEnvironments:subscriptionEvent', input)
  first.close()
  expect(old.watchRetirement().signal.aborted).toBe(true)
  old.send('runtimeEnvironments:subscriptionEvent', input)
  expect(events).toEqual([input])
})
