import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { setPtyHostBindings, type PtyIpcSurface } from '../pty-host-bindings'
import { createPtyIpcSession, type PtyIpcSession, type PtyRendererDelivery } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { installPtyWriteIpcHandlers } from '../ipc/write'
import { installPtyResizeVisibilityIpc } from '../ipc/resize-visibility'
import { installPtySerializeBufferIpc } from '../ipc/serialize-buffer'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { ptyOwnership } from '../provider/ownership-state'
import {
  activeRendererPtys,
  interactiveOutputCharsByPty,
  lastInputAtByPty,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './visibility-state'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  isHiddenRendererPty
} from './pty-hidden-delivery-gate'
import {
  disposeActivePtyWindowHolders,
  movePtyToWindow,
  resolvePtyHolderWindow
} from './pty-window-holder'

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  readonly sent: { channel: string; payload: unknown }[] = []

  isDestroyed = (): boolean => this.destroyed

  send = (channel: string, payload?: unknown): void => {
    this.sent.push({ channel, payload })
  }

  sentOn(channel: string): unknown[] {
    return this.sent.filter((entry) => entry.channel === channel).map((entry) => entry.payload)
  }

  dataChunks(): string[] {
    const chunks: string[] = []
    for (const payload of this.sentOn('pty:data')) {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'data' in payload &&
        typeof payload.data === 'string'
      ) {
        chunks.push(payload.data)
      }
    }
    return chunks
  }
}

class FakeWindow {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = true
  visible = true
  minimized = false

  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  isVisible = (): boolean => this.visible
  isMinimized = (): boolean => this.minimized

  destroy(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.webContents.emit('destroyed')
  }

  asDelivery(): PtyRendererDelivery {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements every member of PtyRendererDelivery.
    return this as unknown as PtyRendererDelivery
  }
}

class FakeIpcSurface implements PtyIpcSurface {
  private readonly handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  >()
  private readonly listeners = new Map<
    string,
    ((event: IpcMainEvent, ...args: unknown[]) => void)[]
  >()

  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void {
    this.handlers.set(channel, listener)
  }

  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void {
    const existing = this.listeners.get(channel) ?? []
    existing.push(listener)
    this.listeners.set(channel, existing)
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel)
  }

  removeAllListeners(channel: string): void {
    this.listeners.delete(channel)
  }

  emitFrom(sender: FakeWebContents, channel: string, ...args: unknown[]): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only inspect event.sender.
    const event = { sender: sender as unknown as WebContents } as IpcMainEvent
    for (const listener of this.listeners.get(channel) ?? []) {
      listener(event, ...args)
    }
  }

  invokeFrom(sender: FakeWebContents, channel: string, ...args: unknown[]): unknown {
    const handler = this.handlers.get(channel)
    if (!handler) {
      throw new Error(`No IPC handler registered for ${channel}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only inspect event.sender.
    const event = { sender: sender as unknown as WebContents } as IpcMainInvokeEvent
    return handler(event, ...args)
  }
}

function createFakeProvider() {
  const writes: { id: string; data: string }[] = []
  const resizes: { id: string; cols: number; rows: number }[] = []
  const acks: { id: string; chars: number }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests invoke only the write/resize/ack/control methods implemented below.
  const provider = {
    hasPty: vi.fn(() => true),
    write: vi.fn((id: string, data: string) => {
      writes.push({ id, data })
      return true
    }),
    resize: vi.fn((id: string, cols: number, rows: number) => {
      resizes.push({ id, cols, rows })
    }),
    acknowledgeDataEvent: vi.fn((id: string, chars: number) => {
      acks.push({ id, chars })
    }),
    sendSignal: vi.fn(async () => {}),
    clearBuffer: vi.fn(async () => {}),
    resetInputModes: vi.fn(async () => {})
  } as unknown as IPtyProvider
  return { provider, writes, resizes, acks }
}

function setupHarness(fullTrustWindows: FakeWindow[] = []) {
  const ipc = new FakeIpcSurface()
  const main = new FakeWindow()
  const knownFullTrust = new Map<number, FakeWindow>([[main.webContents.id, main]])
  for (const win of fullTrustWindows) {
    knownFullTrust.set(win.webContents.id, win)
  }
  setPtyHostBindings({
    ipc,
    resolveFullTrustWindowOfSender: (sender) => {
      const found = knownFullTrust.get(sender.id)
      return found && !found.isDestroyed() ? found.asDelivery() : null
    }
  })

  const fakeProvider = createFakeProvider()
  setLocalPtyProvider(fakeProvider.provider)

  const session: PtyIpcSession = createPtyIpcSession({
    mainWindow: main.asDelivery()
  })
  wirePtyIpcSession(session)
  installPtyWriteIpcHandlers({ ptyWindowHolders: session.ptyWindowHolders })
  installPtyResizeVisibilityIpc(session)
  installPtySerializeBufferIpc(session)

  return { ipc, main, session, fakeProvider, knownFullTrust }
}

describe('PTY per-window holder, delivery, input, and view-state invariants (P3)', () => {
  const originalLocalProvider = getLocalPtyProvider()

  beforeEach(() => {
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
    lastInputAtByPty.clear()
    interactiveOutputCharsByPty.clear()
    ptySizes.clear()
    ptyOwnership.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    disposeActivePtyWindowHolders()
    setLocalPtyProvider(originalLocalProvider)
    setPtyHostBindings({})
    ptyOwnership.clear()
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
    lastInputAtByPty.clear()
    interactiveOutputCharsByPty.clear()
    ptySizes.clear()
  })

  it('keeps exactly one holding window per PTY and routes pty:* events only to that holder', async () => {
    const windowB = new FakeWindow()
    const { ipc, main, session } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(resolvePtyHolderWindow('pty-1')).toBe(main.asDelivery())
    expect(resolvePtyHolderWindow('pty-2')).toBe(main.asDelivery())

    // Move pty-2 to windowB; pty-1 stays on main.
    expect(movePtyToWindow('pty-2', windowB.asDelivery())).toBe(true)
    expect(resolvePtyHolderWindow('pty-1')).toBe(main.asDelivery())
    expect(resolvePtyHolderWindow('pty-2')).toBe(windowB.asDelivery())

    session.sendPtySpawnedToRenderer('pty-1')
    session.sendPtySpawnedToRenderer('pty-2')
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'main-out' }, 8)
    session.acceptPtyDataForRenderer({ id: 'pty-2', data: 'winB-out' }, 8)
    session.flushPendingData()
    session.sendModelRestoreNeededMarker('pty-1', 'delivery-heal', 8)
    session.sendModelRestoreNeededMarker('pty-2', 'delivery-heal', 8)

    expect(main.webContents.sentOn('pty:spawned')).toEqual([
      expect.objectContaining({ id: 'pty-1' })
    ])
    expect(windowB.webContents.sentOn('pty:spawned')).toEqual([
      expect.objectContaining({ id: 'pty-2' })
    ])
    expect(main.webContents.dataChunks()).toEqual(['main-out'])
    expect(windowB.webContents.dataChunks()).toEqual(['winB-out'])
    expect(main.webContents.sentOn('pty:modelRestoreNeeded')).toEqual([
      expect.objectContaining({ id: 'pty-1' })
    ])
    expect(windowB.webContents.sentOn('pty:modelRestoreNeeded')).toEqual([
      expect.objectContaining({ id: 'pty-2' })
    ])

    // Serialize request goes only to the holding window, and only that window may answer it.
    const serializePromise = session.requestSerializedBuffer('pty-2')
    const [req] = windowB.webContents.sentOn('pty:serializeBuffer:request')
    expect(req).toEqual(expect.objectContaining({ ptyId: 'pty-2' }))
    expect(main.webContents.sentOn('pty:serializeBuffer:request')).toEqual([])
    const requestId =
      typeof req === 'object' &&
      req !== null &&
      'requestId' in req &&
      typeof req.requestId === 'string'
        ? req.requestId
        : ''
    expect(requestId.length).toBeGreaterThan(0)

    // Spoofed reply from main (non-holder) is ignored; reply from windowB settles the request.
    ipc.emitFrom(main.webContents, 'pty:serializeBuffer:response', {
      requestId,
      snapshot: { data: 'spoofed', cols: 10, rows: 5 }
    })
    ipc.emitFrom(windowB.webContents, 'pty:serializeBuffer:response', {
      requestId,
      snapshot: { data: 'real-snapshot', cols: 80, rows: 24 }
    })
    await expect(serializePromise).resolves.toEqual({
      data: 'real-snapshot',
      cols: 80,
      rows: 24
    })

    // Exit routes only to the holding window.
    session.sendPtyExitToRenderer({ id: 'pty-2', code: 0 })
    expect(windowB.webContents.sentOn('pty:exit')).toEqual([
      expect.objectContaining({ id: 'pty-2', code: 0 })
    ])
    expect(main.webContents.sentOn('pty:exit')).toEqual([])
  })

  it('rejects pty:write and pty:writeAccepted from any non-holding window and accepts the holder', () => {
    const windowB = new FakeWindow()
    const companion = new FakeWindow()
    const { ipc, main, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)

    // Initially main holds pty-1.
    ipc.emitFrom(windowB.webContents, 'pty:write', {
      id: 'pty-1',
      data: 'from-non-holder',
      inputKind: 'driving'
    })
    expect(
      ipc.invokeFrom(windowB.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'from-non-holder-accepted',
        inputKind: 'driving'
      })
    ).toBe(false)
    expect(
      ipc.invokeFrom(companion.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'from-companion',
        inputKind: 'driving'
      })
    ).toBe(false)
    expect(fakeProvider.writes).toEqual([])

    ipc.emitFrom(main.webContents, 'pty:write', {
      id: 'pty-1',
      data: 'from-main',
      inputKind: 'driving'
    })
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'from-main-2',
        inputKind: 'driving'
      })
    ).toBe(true)
    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'from-main' },
      { id: 'pty-1', data: 'from-main-2' }
    ])

    // Move pty-1 to windowB: windowB becomes the sole accepted writer; main is now rejected.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)

    ipc.emitFrom(main.webContents, 'pty:write', {
      id: 'pty-1',
      data: 'stale-main',
      inputKind: 'driving'
    })
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'stale-main-2',
        inputKind: 'driving'
      })
    ).toBe(false)

    ipc.emitFrom(windowB.webContents, 'pty:write', {
      id: 'pty-1',
      data: 'from-winB',
      inputKind: 'driving'
    })
    expect(
      ipc.invokeFrom(windowB.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'from-winB-2',
        inputKind: 'driving'
      })
    ).toBe(true)

    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'from-main' },
      { id: 'pty-1', data: 'from-main-2' },
      { id: 'pty-1', data: 'from-winB' },
      { id: 'pty-1', data: 'from-winB-2' }
    ])
  })

  it('rejects visibility, hidden claims, interest, resize, and acks from a non-holding window', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    // Main marks pty-1 visible and resizes it.
    ipc.emitFrom(main.webContents, 'pty:setRendererPtyVisible', { id: 'pty-1', visible: true })
    ipc.emitFrom(main.webContents, 'pty:resize', { id: 'pty-1', cols: 120, rows: 40 })
    expect(visibleRendererPtys.has('pty-1')).toBe(true)
    expect(ptySizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })

    // Send a chunk so main has in-flight bytes.
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'hello' }, 5)
    session.flushPendingData()
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(5)

    // Non-holder (windowB) tries to hide, resize, mark invisible, set interest, and spoof an ACK.
    ipc.emitFrom(windowB.webContents, 'pty:setHiddenRendererPty', { id: 'pty-1', hidden: true })
    ipc.emitFrom(windowB.webContents, 'pty:setRendererPtyVisible', { id: 'pty-1', visible: false })
    ipc.emitFrom(windowB.webContents, 'pty:resize', { id: 'pty-1', cols: 20, rows: 5 })
    ipc.emitFrom(windowB.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 5 })
    ipc.emitFrom(windowB.webContents, 'pty:setPtyDeliveryInterest', {
      id: 'pty-1',
      interested: true
    })

    // None of windowB's mutations took effect; main's pane keeps receiving output.
    expect(isHiddenRendererPty('pty-1')).toBe(false)
    expect(visibleRendererPtys.has('pty-1')).toBe(true)
    expect(ptySizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })
    expect(fakeProvider.resizes).toEqual([{ id: 'pty-1', cols: 120, rows: 40 }])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(5)

    session.acceptPtyDataForRenderer({ id: 'pty-1', data: '-still-live' }, 16)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['hello', '-still-live'])

    // Holding window (main) can ACK and resize normally.
    ipc.emitFrom(main.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 16 })
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(0)
  })

  it('delivers output once, in order, across attach-before-detach moves with no lost keystrokes', () => {
    vi.useFakeTimers()
    const windowB = new FakeWindow()
    const deadWindow = new FakeWindow()
    deadWindow.destroy()

    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')

    // 1. Chunk 1 flushes to main.
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'chunk1-' }, 7)
    session.flushPendingData()

    // 2. Chunk 2 is queued (not yet flushed).
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'chunk2-' }, 14)

    // 3. Attempting to move to a dead window fails without detaching main.
    expect(movePtyToWindow('pty-1', deadWindow.asDelivery())).toBe(false)
    expect(resolvePtyHolderWindow('pty-1')).toBe(main.asDelivery())
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'k1',
        inputKind: 'driving'
      })
    ).toBe(true)

    // 4. Move to windowB BEFORE windowB's dispatcher is ready.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    expect(resolvePtyHolderWindow('pty-1')).toBe(windowB.asDelivery())

    // 5. Chunk 3 arrives while windowB is still booting; flushing must hold queued bytes without dropping or sending to main.
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'chunk3' }, 20)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['chunk1-'])
    expect(windowB.webContents.dataChunks()).toEqual([])

    // Keystrokes from the new holder are accepted immediately upon move.
    expect(
      ipc.invokeFrom(windowB.webContents, 'pty:writeAccepted', {
        id: 'pty-1',
        data: 'k2',
        inputKind: 'driving'
      })
    ).toBe(true)

    // 6. WindowB finishes booting and announces dispatcher ready; queued chunks flush once, in order.
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')
    session.flushPendingData()

    const allDelivered = [
      ...main.webContents.dataChunks(),
      ...windowB.webContents.dataChunks()
    ].join('')
    expect(main.webContents.dataChunks()).toEqual(['chunk1-'])
    expect(windowB.webContents.dataChunks().join('')).toBe('chunk2-chunk3')
    expect(allDelivered).toBe('chunk1-chunk2-chunk3')
    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'k1' },
      { id: 'pty-1', data: 'k2' }
    ])
  })

  it('detaches the old window hidden claim on move and preserves cumulative ACK alignment on round-trip', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    // Main receives 5 chars, ACKs 5, then marks pty-1 hidden.
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: '12345' }, 5)
    session.flushPendingData()
    ipc.emitFrom(main.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 5 })
    ipc.emitFrom(main.webContents, 'pty:setHiddenRendererPty', { id: 'pty-1', hidden: true })
    expect(isHiddenRendererPty('pty-1')).toBe(true)

    // Move to windowB: main's hidden claim is detached so windowB receives live output immediately.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    expect(isHiddenRendererPty('pty-1')).toBe(false)

    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'abcd' }, 9)
    session.flushPendingData()
    expect(windowB.webContents.dataChunks()).toEqual(['abcd'])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(4)

    // WindowB ACKs from its own cumulative total (4).
    ipc.emitFrom(windowB.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 4 })
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(0)

    // Move back to main: main's cumulative ACK counter continues from 5 (+ 3 = 8).
    expect(movePtyToWindow('pty-1', null)).toBe(true)
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'xyz' }, 12)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['12345', 'xyz'])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(3)

    ipc.emitFrom(main.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 8 })
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(0)
  })

  it('isolates window close and reload: closing main keeps windowB streaming, closing windowB returns PTYs to main', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)

    // Reloading windowB must not reset main's dispatcher readiness or main's PTY delivery.
    windowB.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    session.acceptPtyDataForRenderer({ id: 'pty-a', data: 'main-ok' }, 7)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['main-ok'])

    // Re-ready windowB, queue a chunk on pty-b, then close windowB: pty-b falls back to main without losing queued output.
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')
    session.acceptPtyDataForRenderer({ id: 'pty-b', data: 'saved-on-close' }, 14)
    windowB.destroy()
    session.flushPendingData()
    expect(resolvePtyHolderWindow('pty-b')).toBe(main.asDelivery())
    expect(main.webContents.dataChunks()).toEqual(['main-ok', 'saved-on-close'])

    // Conversely, if a new windowC holds pty-c and main closes, windowC keeps streaming uninterrupted.
    const windowC = new FakeWindow()
    session.ptyWindowHolders.registerWindow(windowC.asDelivery())
    ipc.emitFrom(windowC.webContents, 'pty:rendererDispatcherReady')
    expect(movePtyToWindow('pty-c', windowC.asDelivery())).toBe(true)

    main.destroy()
    session.acceptPtyDataForRenderer({ id: 'pty-c', data: 'survives-main-close' }, 19)
    session.flushPendingData()
    expect(windowC.webContents.dataChunks()).toEqual(['survives-main-close'])
  })
})
