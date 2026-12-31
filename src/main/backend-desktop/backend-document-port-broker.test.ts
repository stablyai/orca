import type { InputAck, NumberedInput } from '#shared/terminal/input/numbered-input'
import type { Session } from '../daemon/sessions/session'
import { BackendDocumentDelivery, serverStreamEndpoint } from '../backend/backend-document-delivery'
import { setupDriverWriteHarness } from '../ipc/pty/delivery/pty-window-holder-test-harness'
import { serverSubscriptionControls } from '../ipc/runtime-environments/subscriptions/runtime-environment-binary-payload'
import { isDocumentRuntimeMethod } from '#shared/rpc-contract/document-runtime-methods'
import { createMockPortPair, openDocument } from './backend-document-port-test-harness'
import { EventEmitter } from 'node:events'
import { MessageChannel, type MessagePort as NodeMessagePort } from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import { BackendDocumentPeers } from '../backend/backend-document-peers'
import { WslHostVisibleWorkByWindow } from '../ipc/wsl/wsl-host-visible-work-windows'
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
  const ipc = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    invoke: async (
      _channel: string,
      _args?: { id?: string; sessionId?: string }
    ): Promise<unknown> => true
  })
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
    replace: (next = replacement) => {
      current = next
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

it('delivers typing once and in order through two lost connections, or none of what follows a gap', async () => {
  const { pair, replacement, ipc, replace } = mockPtyPorts()
  const last = createMockPortPair()
  vi.stubGlobal('addEventListener', ipc.on.bind(ipc))
  try {
    const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
    const { writeNumberedSessionInput } = await import('../daemon/sessions/session-input-path')
    let shell = ''
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the receiver reads.
    const session = {
      incarnationId: 'shell-1',
      isAlive: true,
      write: (data: string) => void (shell += data)
    } as unknown as Session
    type Frame = { p: NumberedInput & { data: string } }
    const settle = (port: typeof pair, p: object): void =>
      port.backendSide.postMessage({ t: 'pty', c: 'pty:inputSettled', p: { id: 't', ...p } })
    const listen = (port: typeof pair): Frame[] => {
      const frames: Frame[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this document only sends pty:write here.
      port.backendSide.toBackendPort().onMessage((frame) => frames.push(frame as Frame))
      return frames
    }
    const apply = ({ p }: Frame, reply: (ack: InputAck) => void): void =>
      void writeNumberedSessionInput(session, p.data, p, reply)
    const flush = () => vi.advanceTimersByTimeAsync(0)
    const type = async (data: string): Promise<void> => {
      ptyApi.write('t', data, 'driving')
      await flush()
    }
    const reopen = async (port: typeof pair): Promise<void> => {
      replace(port)
      ipc.emit('backend:connectionChanged', {}, { connected: true })
      await flush()
    }
    const [first, second, third] = [listen(pair), listen(replacement), listen(last)]
    const lost: string[] = []
    ptyApi.onDroppedReconnectInput?.((ids) => lost.push(...ids))
    ptyApi.onData(() => {})
    await flush()
    let [inputShell, gone] = ['shell-1', '']
    ipc.invoke = async (channel, args) =>
      channel === 'pty:spawn' ? { id: args?.sessionId, inputShell } : args?.id !== gone
    const attach = (sessionId = 't') => ptyApi.spawn({ cols: 80, rows: 24, sessionId })
    await attach()
    await attach('ended')
    ptyApi.write('t', 'b', 'driving')
    await type('c')
    // The shell gets "b"; its confirmation and "c" are lost with the connection.
    apply(first[0], () => {})
    ipc.emit('backend:connectionChanged', {}, { connected: false })
    ptyApi.write('t', '\r', 'driving')
    gone = 'ended'
    await reopen(replacement)
    // No exit comes for a terminal that ended meanwhile. The living one keeps its text before any attach.
    expect(['t', 'ended'].map((id) => ptyApi.keepsInput?.(id))).toEqual([true, false])
    second.slice(0, 2).forEach((frame) => apply(frame, () => {}))
    ipc.emit('backend:connectionChanged', {}, { connected: false })
    ptyApi.write('t', 'd', 'driving')
    await reopen(last)
    expect(third.map(({ p }) => [p.data, p.resumed])).toEqual([
      ['b', true],
      ['c', true],
      ['\r', true],
      ['d', undefined]
    ])
    // Newer text that skips the kept input must not overtake it.
    const verified = () =>
      ptyApi.writeAccepted('t', 'v', 'driving', { requireWriteSettlement: true })
    expect(await verified()).toBe(false)
    const { stream } = third[0].p
    third.splice(0).forEach(() => {
      settle(last, { stream, shell: 'shell-1', applied: 0, reason: 'not-ready' })
    })
    await flush()
    await type('e')
    expect(third).toEqual([])
    await vi.advanceTimersByTimeAsync(100)
    third.splice(0).forEach((frame) => apply(frame, (ack) => settle(last, ack)))
    await vi.advanceTimersByTimeAsync(2000)
    expect(shell).toBe('bc\rde')
    // A confirmation overtakes the resend of a late refusal; the next key must not wait for either.
    ptyApi.write('t', 'f', 'driving')
    await type('g')
    settle(last, { stream, shell: 'shell-1', applied: 5, reason: 'gap' })
    settle(last, { stream, shell: 'shell-1', applied: 6 })
    await flush()
    expect(third.at(-1)?.p).toMatchObject({ data: 'g', resumed: true })
    expect(await verified()).toBe(false)
    await type('h')
    third.splice(0).forEach((frame) => apply(frame, () => {}))
    expect(shell).toBe('bc\rdefgh')
    ptyApi.write('t', 'i', 'driving')
    await type('j')
    third.splice(0)
    settle(last, { stream, shell: 'shell-1', applied: 0, reason: 'unknown' })
    await flush()
    expect(lost).toEqual(['t'])
    ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(third).toEqual([])
    // Another shell answers for the terminal while "k" waits for the old one.
    await type('k')
    settle(last, { ...third.splice(0)[0].p, applied: 0, reason: 'not-ready' })
    await flush()
    inputShell = 'shell-2'
    await attach()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(third).toEqual([])
    // Moved to another window: the record goes, but a key still on its way keeps its notice.
    const moveAway = () =>
      last.backendSide.postMessage({ t: 'pty', c: 'pty:detached', p: { id: 't' } })
    await type('l')
    settle(last, { ...third.splice(0)[0].p, applied: 1 })
    moveAway()
    await flush()
    expect(ptyApi.keepsInput?.('t')).toBe(false)
    await attach()
    await type('m')
    const moved = third.splice(0)[0].p
    lost.length = 0
    moveAway()
    await flush()
    expect(lost).toEqual([])
    settle(last, { ...moved, applied: 0, reason: 'refused' })
    await vi.advanceTimersByTimeAsync(700)
    expect(lost).toEqual(['t'])
    // A phone takes control and gives it back while a refused key is on its way again.
    await attach()
    await type('n')
    const refuse = () => settle(last, { ...third.at(-1)!.p, applied: 0, reason: 'not-ready' })
    refuse()
    await vi.advanceTimersByTimeAsync(100)
    // A reload in that moment names the terminal, as the text can still be refused.
    vi.stubGlobal('sessionStorage', { setItem: (_key: string, ids: string) => lost.push(ids) })
    ipc.emit('pagehide')
    ipc.emit('runtime:terminalDriverChanged', {}, { ptyId: 't', driver: { kind: 'mobile' } })
    refuse()
    await vi.advanceTimersByTimeAsync(10_000)
    // Closed before the first answer. A late refusal sends neither key again; only the phone's gives a notice.
    await type('o')
    refuse()
    ptyApi.kill('t').catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    expect([...lost, ...third.map(({ p }) => p?.data)].join()).toBe('t,["t"],t,n,n,o,')
  } finally {
    ;[pair, replacement, last].forEach((port) => port.backendSide.close())
    vi.unstubAllGlobals()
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
  expect(pages.authorize({ ...call, channel: 'plugins:setEnabled' })).toMatchObject({ senderId: 0 })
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

it('keeps the replacement document’s WSL work when the old document closes late', () => {
  let visible: string[] = []
  const work = new WslHostVisibleWorkByWindow((ids) => {
    visible = ids
  })
  const senders = createBackendSyntheticSenderRegistry()
  const old = senders.get(1)
  const replacement = createBackendSyntheticSenderRegistry()
  const current = replacement.get(1)
  work.report(old, ['first'])
  work.report(current, ['busy'])
  senders.cleanup(1)
  expect(visible).toEqual(['busy'])
  work.report(old, ['late'])
  replacement.cleanup(1)
  expect(visible).toEqual([])
})
