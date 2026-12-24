import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  TERMINAL_INPUT_CHUNK_MAX_BYTES,
  TERMINAL_INPUT_MAX_BYTES
} from '../../../../shared/terminal/input/terminal-input'
import { setPtyHostBindings } from '../pty-host-bindings'
import { installPtyKillIpcHandler } from '../ipc/renderer-kill'
import { attachPaneView } from '../ipc/attach-pane'
import {
  attachMainPtyWindow,
  detachMainPtyWindow,
  disposePtyIpc,
  installPtyIpc
} from '../register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { ptyIncarnationById, ptyOwnership } from '../../../providers/pty/ownership-state'
import {
  PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS,
  PTY_RENDERER_TOTAL_IN_FLIGHT_HIGH_WATER_CHARS
} from './constants'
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
  resolvePtyHolderWindow,
  setDefaultPtyHolderWindow,
  type HeldInputRefusedNotice
} from './pty-window-holder'
import {
  driveWrite,
  fakeInvokeEvent,
  FakeWindow,
  setupHarness,
  setupInstalledPtyHarness
} from './pty-window-holder-test-harness'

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
    ptyIncarnationById.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    disposePtyIpc()
    disposeActivePtyWindowHolders()
    setLocalPtyProvider(originalLocalProvider)
    setPtyHostBindings({})
    ptyOwnership.clear()
    ptyIncarnationById.clear()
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
    ipc.emitFrom(windowB.webContents, 'pty:write', driveWrite('pty-1', 'from-non-holder'))
    expect(
      ipc.invokeFrom(
        windowB.webContents,
        'pty:writeAccepted',
        driveWrite('pty-1', 'from-non-holder-accepted')
      )
    ).toBe(false)
    expect(
      ipc.invokeFrom(
        companion.webContents,
        'pty:writeAccepted',
        driveWrite('pty-1', 'from-companion')
      )
    ).toBe(false)
    expect(fakeProvider.writes).toEqual([])

    ipc.emitFrom(main.webContents, 'pty:write', driveWrite('pty-1', 'from-main'))
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', driveWrite('pty-1', 'from-main-2'))
    ).toBe(true)
    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'from-main' },
      { id: 'pty-1', data: 'from-main-2' }
    ])

    // Move pty-1 to windowB: windowB becomes the sole accepted writer; main is now rejected.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)

    ipc.emitFrom(main.webContents, 'pty:write', driveWrite('pty-1', 'stale-main'))
    expect(
      ipc.invokeFrom(main.webContents, 'pty:writeAccepted', driveWrite('pty-1', 'stale-main-2'))
    ).toBe(false)

    ipc.emitFrom(windowB.webContents, 'pty:write', driveWrite('pty-1', 'from-winB'))
    expect(
      ipc.invokeFrom(windowB.webContents, 'pty:writeAccepted', driveWrite('pty-1', 'from-winB-2'))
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

  it('detaches the old window hidden claim and resets cumulative ACK accounting to zero on round-trip (F5)', () => {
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

    // Move to windowB: main's hidden claim and accounting are detached and pty:detached is sent.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    expect(isHiddenRendererPty('pty-1')).toBe(false)
    expect(main.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-1' }])
    expect(session.ptyWindowHolders.getDefaultSlot()?.deliveryAccountingByPty.has('pty-1')).toBe(
      false
    )

    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'abcd' }, 9)
    session.flushPendingData()
    expect(windowB.webContents.dataChunks()).toEqual(['abcd'])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(4)

    // WindowB ACKs from its own cumulative total (4).
    ipc.emitFrom(windowB.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 4 })
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(0)

    // Move back to main: both sides restarted at zero on detach, so main ACKs 3 (not 8).
    expect(movePtyToWindow('pty-1', null)).toBe(true)
    expect(windowB.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-1' }])
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'xyz' }, 12)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['12345', 'xyz'])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe(3)

    ipc.emitFrom(main.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 3 })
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

  it('releases unacked in-flight credit at move time, acks the producer once, and unblocks the new window', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    // Fill main's per-PTY in-flight budget without ACKing so further output is credit-gated.
    const bigChunk = 'x'.repeat(PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS + 64)
    session.sendPtyDataToRenderer('pty-1', { id: 'pty-1', data: bigChunk })
    expect(session.canSendPtyDataToRenderer('pty-1')).toBe(false)
    expect(session.rendererInFlightTotalChars).toBe(bigChunk.length)

    // Queue a follow-up chunk while credit-blocked.
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'after-move' }, bigChunk.length + 10)
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual([bigChunk])

    // Move to windowB: main's debt is released, producer is acked once, and windowB drains immediately.
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    expect(fakeProvider.acks).toEqual([{ id: 'pty-1', chars: bigChunk.length }])
    expect(session.ptyWindowHolders.getDefaultSlot()?.inFlightTotalChars).toBe(0)
    expect(session.canSendPtyDataToRenderer('pty-1')).toBe(true)

    session.flushPendingData()
    expect(windowB.webContents.dataChunks()).toEqual(['after-move'])
    expect(session.getRendererInFlightCharsForPty('pty-1')).toBe('after-move'.length)
    expect(session.rendererInFlightTotalChars).toBe('after-move'.length)
  })

  it('rejects writes from the old window after a move and writes heldInput passed at commit exactly once', () => {
    const windowB = new FakeWindow()
    const deadWindow = new FakeWindow()
    deadWindow.destroy()
    const { ipc, main, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)

    // Failed move to dead window must not write heldInput.
    expect(
      movePtyToWindow('pty-1', deadWindow.asDelivery(), {
        heldInput: [{ data: 'must-not-write', inputKind: 'driving' }]
      })
    ).toBe(false)
    expect(fakeProvider.writes).toEqual([])

    // Commit with heldInput writes it once synchronously after switching the holder.
    expect(
      movePtyToWindow('pty-1', windowB.asDelivery(), {
        heldInput: [{ data: 'held-keys', inputKind: 'driving' }]
      })
    ).toBe(true)
    expect(fakeProvider.writes).toEqual([{ id: 'pty-1', data: 'held-keys' }])

    // Late writes from the old window after the switch are rejected.
    ipc.emitFrom(main.webContents, 'pty:write', driveWrite('pty-1', 'stale-old-window'))
    expect(
      ipc.invokeFrom(
        main.webContents,
        'pty:writeAccepted',
        driveWrite('pty-1', 'stale-old-window-accepted')
      )
    ).toBe(false)
    expect(fakeProvider.writes).toEqual([{ id: 'pty-1', data: 'held-keys' }])

    // Writes from the new holder succeed after heldInput.
    ipc.emitFrom(windowB.webContents, 'pty:write', driveWrite('pty-1', 'new-window-keys'))
    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'held-keys' },
      { id: 'pty-1', data: 'new-window-keys' }
    ])
  })

  it('preserves other windows holders, queues, readiness, and visibility across main-window re-attach (F1)', () => {
    const main1 = new FakeWindow()
    const main2 = new FakeWindow()
    const main3 = new FakeWindow()
    const windowB = new FakeWindow()
    const { ipc, session } = setupInstalledPtyHarness([main1, main2, main3, windowB])
    ptyOwnership.set('pty-main', LOCAL_EXECUTION_HOST_ID)
    ptyOwnership.set('pty-b', LOCAL_EXECUTION_HOST_ID)

    attachMainPtyWindow(main1.asDelivery())
    ipc.emitFrom(main1.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)
    ipc.emitFrom(windowB.webContents, 'pty:setRendererPtyVisible', { id: 'pty-b', visible: true })
    ipc.emitFrom(windowB.webContents, 'pty:setActiveRendererPty', { id: 'pty-b', active: true })
    session.acceptPtyDataForRenderer({ id: 'pty-b', data: 'queued-before-reattach' }, 22)

    // macOS close-then-reopen: main1 closes, windowB keeps its state and streams, then main2 attaches.
    main1.destroy()
    detachMainPtyWindow(main1.asDelivery())

    // Re-entrant installPtyIpc on Dock reopen returns the same session without resetting windowB.
    expect(installPtyIpc()).toBe(session)
    attachMainPtyWindow(main2.asDelivery())

    const slotB = session.ptyWindowHolders.resolveLiveSlot('pty-b')
    expect(resolvePtyHolderWindow('pty-b')).toBe(windowB.asDelivery())
    expect(slotB?.dispatcherReady).toBe(true)
    expect(visibleRendererPtys.has('pty-b')).toBe(true)
    expect(activeRendererPtys.has('pty-b')).toBe(true)

    // Queued output for windowB drains immediately without needing windowB to re-handshake.
    session.flushPendingData()
    expect(windowB.webContents.dataChunks()).toEqual(['queued-before-reattach'])

    // Main2 receives main's terminals once it announces readiness and accepts writes.
    ipc.emitFrom(main2.webContents, 'pty:rendererDispatcherReady')
    session.acceptPtyDataForRenderer({ id: 'pty-main', data: 'reopened-main-out' }, 17)
    session.flushPendingData()
    expect(main2.webContents.dataChunks()).toEqual(['reopened-main-out'])
    expect(
      ipc.invokeFrom(main2.webContents, 'pty:writeAccepted', {
        id: 'pty-main',
        data: 'ok',
        inputKind: 'driving'
      })
    ).toBe(true)

    // macOS overlap: main3 attaches before main2 closes; late main2 close must not detach main3.
    attachMainPtyWindow(main3.asDelivery())
    expect(main2.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-main' }])
    main2.destroy()
    detachMainPtyWindow(main2.asDelivery())
    expect(resolvePtyHolderWindow('pty-main')).toBe(main3.asDelivery())
    expect(resolvePtyHolderWindow('pty-b')).toBe(windowB.asDelivery())
  })

  it('isolates backpressure per window: one stalled window does not block another', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)

    // Exhaust main's total in-flight budget without ACKing.
    const stallPayload = 's'.repeat(PTY_RENDERER_TOTAL_IN_FLIGHT_HIGH_WATER_CHARS + 128)
    session.sendPtyDataToRenderer('pty-main', { id: 'pty-main', data: stallPayload })
    expect(session.canSendPtyDataToRenderer('pty-main')).toBe(false)

    // Main's follow-up output stays blocked, while windowB keeps streaming unblocked.
    session.acceptPtyDataForRenderer({ id: 'pty-main', data: 'blocked-on-main' }, 15)
    session.acceptPtyDataForRenderer({ id: 'pty-b', data: 'fast-on-winB-1' }, 14)
    session.flushPendingData()
    session.acceptPtyDataForRenderer({ id: 'pty-b', data: 'fast-on-winB-2' }, 28)
    session.flushPendingData()

    expect(main.webContents.dataChunks()).toEqual([stallPayload])
    expect(windowB.webContents.dataChunks()).toEqual(['fast-on-winB-1', 'fast-on-winB-2'])
  })

  it('resets only the crashed window on render-process-gone without affecting main', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)

    // Set visibility, active, hidden, in-flight, and pending state on both windows.
    ipc.emitFrom(main.webContents, 'pty:setRendererPtyVisible', { id: 'pty-main', visible: true })
    ipc.emitFrom(main.webContents, 'pty:setActiveRendererPty', { id: 'pty-main', active: true })
    ipc.emitFrom(windowB.webContents, 'pty:setRendererPtyVisible', { id: 'pty-b', visible: true })
    ipc.emitFrom(windowB.webContents, 'pty:setActiveRendererPty', { id: 'pty-b', active: true })
    ipc.emitFrom(windowB.webContents, 'pty:setHiddenRendererPty', { id: 'pty-b', hidden: true })

    session.sendPtyDataToRenderer('pty-main', { id: 'pty-main', data: 'main-inflight' })
    session.sendPtyDataToRenderer('pty-b', { id: 'pty-b', data: 'winB-inflight' })
    session.acceptPtyDataForRenderer({ id: 'pty-main', data: 'main-queued' }, 24)
    session.setPendingPtyData('pty-b', { data: 'winB-queued' })

    // Crash windowB.
    windowB.webContents.emit('render-process-gone', { reason: 'crashed', exitCode: 1 })

    const mainSlot = session.ptyWindowHolders.resolveLiveSlot('pty-main')
    const slotB = session.ptyWindowHolders.resolveLiveSlot('pty-b')

    // WindowB's state is reset and its in-flight credit released.
    expect(slotB?.dispatcherReady).toBe(false)
    expect(slotB?.inFlightTotalChars).toBe(0)
    expect(slotB?.deliveryAccountingByPty.size).toBe(0)
    expect(session.pendingData.get('pty-b')).toBeUndefined()
    expect(activeRendererPtys.has('pty-b')).toBe(false)
    expect(visibleRendererPtys.has('pty-b')).toBe(false)
    expect(isHiddenRendererPty('pty-b')).toBe(false)
    expect(fakeProvider.acks).toEqual([{ id: 'pty-b', chars: 'winB-inflight'.length }])

    // Main's state and delivery are completely untouched.
    expect(mainSlot?.dispatcherReady).toBe(true)
    expect(mainSlot?.inFlightTotalChars).toBe('main-inflight'.length)
    expect(session.rendererInFlightTotalChars).toBe('main-inflight'.length)
    expect(activeRendererPtys.has('pty-main')).toBe(true)
    expect(visibleRendererPtys.has('pty-main')).toBe(true)
    expect(session.pendingData.get('pty-main')?.data).toBe('main-queued')
    session.flushPendingData()
    expect(main.webContents.dataChunks()).toEqual(['main-inflight', 'main-queued'])
  })

  it('clears every slot accounting and the explicit holder when a non-main PTY exits', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)
    session.sendPtyDataToRenderer('pty-b', { id: 'pty-b', data: 'unacked-before-exit' })
    const slotB = session.ptyWindowHolders.resolveLiveSlot('pty-b')
    expect(slotB?.inFlightTotalChars).toBe('unacked-before-exit'.length)
    expect(session.rendererInFlightTotalChars).toBe('unacked-before-exit'.length)

    session.sendPtyExitToRenderer({ id: 'pty-b', code: 0 })

    expect(windowB.webContents.sentOn('pty:exit')).toEqual([
      expect.objectContaining({ id: 'pty-b', code: 0 })
    ])
    expect(main.webContents.sentOn('pty:exit')).toEqual([])
    expect(slotB?.deliveryAccountingByPty.has('pty-b')).toBe(false)
    expect(slotB?.inFlightTotalChars).toBe(0)
    expect(session.ptyWindowHolders.getDefaultSlot()?.deliveryAccountingByPty.has('pty-b')).toBe(
      false
    )
    expect(session.rendererInFlightTotalChars).toBe(0)
    // Explicit holder cleared so the id falls back to the default slot.
    expect(resolvePtyHolderWindow('pty-b')).toBe(main.asDelivery())
  })

  it('setDefaultWindow releases the old default slot credit and marks without touching other windows (F4)', () => {
    const windowB = new FakeWindow()
    const newMain = new FakeWindow()
    const { ipc, main, session, fakeProvider, knownFullTrust } = setupHarness([windowB, newMain])
    knownFullTrust.set(newMain.webContents.id, newMain)
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(newMain.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)

    // Set credit and view/hidden marks on both main's implicit PTY and windowB's explicit PTY.
    ipc.emitFrom(main.webContents, 'pty:setActiveRendererPty', { id: 'pty-main', active: true })
    ipc.emitFrom(main.webContents, 'pty:setRendererPtyVisible', { id: 'pty-main', visible: true })
    ipc.emitFrom(main.webContents, 'pty:setHiddenRendererPty', { id: 'pty-main', hidden: true })
    ipc.emitFrom(windowB.webContents, 'pty:setActiveRendererPty', { id: 'pty-b', active: true })
    ipc.emitFrom(windowB.webContents, 'pty:setRendererPtyVisible', { id: 'pty-b', visible: true })
    ipc.emitFrom(windowB.webContents, 'pty:setHiddenRendererPty', { id: 'pty-b', hidden: true })

    session.sendPtyDataToRenderer('pty-main', { id: 'pty-main', data: 'main-credit' })
    session.sendPtyDataToRenderer('pty-b', { id: 'pty-b', data: 'winB-credit' })

    const oldMainSlot = session.ptyWindowHolders.getDefaultSlot()

    const detachedCountBefore = main.webContents.sentOn('pty:detached').length
    setDefaultPtyHolderWindow(newMain.asDelivery())

    // Old default slot's credit, accounting, and marks are detached; pty:detached is sent for main's PTY only.
    expect(oldMainSlot?.deliveryAccountingByPty.has('pty-main')).toBe(false)
    expect(oldMainSlot?.inFlightTotalChars).toBe(0)
    expect(main.webContents.sentOn('pty:detached').slice(detachedCountBefore)).toEqual([
      { id: 'pty-main' }
    ])
    expect(fakeProvider.acks).toEqual([{ id: 'pty-main', chars: 'main-credit'.length }])
    expect(activeRendererPtys.has('pty-main')).toBe(false)
    expect(visibleRendererPtys.has('pty-main')).toBe(false)
    expect(rendererVisibilityKnownPtys.has('pty-main')).toBe(false)
    expect(isHiddenRendererPty('pty-main')).toBe(false)
    expect(resolvePtyHolderWindow('pty-main')).toBe(newMain.asDelivery())

    // WindowB's explicit PTY is completely untouched.
    const slotB = session.ptyWindowHolders.resolveLiveSlot('pty-b')
    expect(resolvePtyHolderWindow('pty-b')).toBe(windowB.asDelivery())
    expect(slotB?.inFlightTotalChars).toBe('winB-credit'.length)
    expect(session.rendererInFlightTotalChars).toBe('winB-credit'.length)
    expect(activeRendererPtys.has('pty-b')).toBe(true)
    expect(visibleRendererPtys.has('pty-b')).toBe(true)
    expect(isHiddenRendererPty('pty-b')).toBe(true)
  })

  it('drops old-slot accounting on move and ignores late ACKs from the old window (F5)', () => {
    const windowB = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    session.sendPtyDataToRenderer('pty-1', { id: 'pty-1', data: 'hello' })
    const mainSlot = session.ptyWindowHolders.getDefaultSlot()!
    expect(mainSlot.deliveryAccountingByPty.has('pty-1')).toBe(true)

    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    expect(mainSlot.deliveryAccountingByPty.has('pty-1')).toBe(false)
    expect(main.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-1' }])
    expect(fakeProvider.acks).toEqual([{ id: 'pty-1', chars: 5 }])

    // A late ACK from the old window (via IPC or directly against the old slot) is ignored.
    ipc.emitFrom(main.webContents, 'pty:ackData', { id: 'pty-1', processedChars: 5 })
    expect(session.applyCumulativeAck('pty-1', 5, mainSlot)).toBe(0)
    expect(fakeProvider.acks).toEqual([{ id: 'pty-1', chars: 5 }])
  })

  it('enforces holder checks on pty:kill, pty:killFenced, and pty:attachPane (F6)', async () => {
    const windowB = new FakeWindow()
    const companion = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ptyIncarnationById.set('pty-1', 'inc-1')

    const startup = Promise.withResolvers<void>()
    installPtyKillIpcHandler({
      ptyWindowHolders: session.ptyWindowHolders,
      getLocalPtyProviderStartupPromise: () => startup.promise,
      shutdownProviderAndDetectExit: async (provider, id, opts) => {
        await provider.shutdown(id, opts)
        return true
      },
      rememberSyntheticKillExit: session.rememberSyntheticKillExit,
      sendPtyExitToRenderer: session.sendPtyExitToRenderer
    })

    const replacing = ipc.invokeFrom(main.webContents, 'pty:kill', { id: 'pty-1', replaced: true })
    expect(movePtyToWindow('pty-1', windowB.asDelivery())).toBe(true)
    startup.resolve()
    await expect(replacing).rejects.toThrow('terminal_pane_owner_changed')
    expect(ptyIncarnationById.get('pty-1')).toBe('inc-1')

    await ipc.invokeFrom(main.webContents, 'pty:kill', { id: 'pty-1' })
    await ipc.invokeFrom(companion.webContents, 'pty:kill', { id: 'pty-1' })
    expect(fakeProvider.kills).toEqual([])

    const fencedRequest = {
      id: 'pty-1',
      expectedIncarnationId: 'inc-1',
      requireNoAgentOwner: false,
      requireUnattached: false
    }
    await expect(
      ipc.invokeFrom(main.webContents, 'pty:killFenced', fencedRequest)
    ).resolves.toEqual({ outcome: 'refused', reason: 'attached' })
    await expect(
      ipc.invokeFrom(companion.webContents, 'pty:killFenced', fencedRequest)
    ).resolves.toEqual({ outcome: 'refused', reason: 'unsupported' })
    expect(fakeProvider.fencedKills).toEqual([])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView only calls settledPaneForAttach here.
    const fakeRuntime = {
      settledPaneForAttach: vi.fn(async () => ({ ptyId: 'pty-1', consumed: false, start: null }))
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView only reads runtime, ptyWindowHolders, and getLocalPtyStartupPromise before holder rejection.
    const attachDeps = {
      runtime: fakeRuntime,
      ptyWindowHolders: session.ptyWindowHolders,
      getLocalPtyStartupPromise: () => undefined
    } as unknown as Parameters<typeof attachPaneView>[0]
    const attachRequest = {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'leaf-1',
      cols: 80,
      rows: 24
    }
    await expect(
      attachPaneView(attachDeps, attachRequest, fakeInvokeEvent(main.webContents))
    ).resolves.toEqual({ state: 'unknown' })
    await expect(
      attachPaneView(attachDeps, attachRequest, fakeInvokeEvent(companion.webContents))
    ).resolves.toEqual({ state: 'unknown' })

    // The holding window (windowB) is accepted on killFenced and kill.
    await expect(
      ipc.invokeFrom(windowB.webContents, 'pty:killFenced', fencedRequest)
    ).resolves.toEqual({ outcome: 'ended' })
    expect(fakeProvider.fencedKills).toEqual(['pty-1'])

    // Unheld PTY (no default window live, no explicit holder) accepts a live full-trust window.
    ptyOwnership.set('pty-2', LOCAL_EXECUTION_HOST_ID)
    main.destroy()
    await ipc.invokeFrom(companion.webContents, 'pty:kill', { id: 'pty-2' })
    expect(fakeProvider.kills).toEqual([])
    await ipc.invokeFrom(windowB.webContents, 'pty:kill', { id: 'pty-2' })
    expect(fakeProvider.kills).toEqual(['pty-2'])
  })

  it('cleans up a destroyed window using its stored WebContents without reading window.webContents (F7)', async () => {
    const windowB = new FakeWindow()
    windowB.throwWebContentsAfterDestroy = true
    const { ipc, session } = setupHarness([windowB])
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')
    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)

    const serializePromise = session.requestSerializedBuffer('pty-b')
    expect(() => windowB.destroy()).not.toThrow()
    await expect(serializePromise).resolves.toBeNull()
  })

  it('keeps hidden daemon PTYs backgrounded and avoids duplicate cleanup in closed-before-destroyed order (N1)', () => {
    const main1 = new FakeWindow()
    const main2 = new FakeWindow()
    const { ipc, session, fakeProvider } = setupInstalledPtyHarness([main1, main2])
    attachMainPtyWindow(main1.asDelivery())
    ipc.emitFrom(main1.webContents, 'pty:rendererDispatcherReady')

    // Mark pty-hidden as hidden (backgrounded on daemon) and pty-vis as visible with in-flight + queued data.
    ipc.emitFrom(main1.webContents, 'pty:setRendererPtyVisible', {
      id: 'pty-hidden',
      visible: false
    })
    ipc.emitFrom(main1.webContents, 'pty:setRendererPtyVisible', { id: 'pty-vis', visible: true })
    ipc.emitFrom(main1.webContents, 'pty:setActiveRendererPty', { id: 'pty-vis', active: true })
    expect(fakeProvider.backgrounded).toEqual([
      { id: 'pty-hidden', background: true },
      { id: 'pty-vis', background: false }
    ])
    session.sendPtyDataToRenderer('pty-vis', { id: 'pty-vis', data: 'inflight' })
    session.setPendingPtyData('pty-vis', { data: 'queued' })
    session.producerFlowControl.update('pty-vis', 2 * 1024 * 1024)

    // Order A: window `closed` runs BEFORE webContents `destroyed`.
    main1.destroyed = true
    detachMainPtyWindow(main1.asDelivery())

    // Hidden PTY must NOT be promoted to foreground (background: false) when closing main.
    expect(fakeProvider.backgrounded).toEqual([
      { id: 'pty-hidden', background: true },
      { id: 'pty-vis', background: false }
    ])
    expect(fakeProvider.acks).toEqual([{ id: 'pty-vis', chars: 'inflight'.length }])
    expect(session.pendingData.size).toBe(0)
    expect(fakeProvider.resumed).toContain('pty-vis')
    expect(activeRendererPtys.has('pty-vis')).toBe(false)
    expect(visibleRendererPtys.has('pty-vis')).toBe(false)
    expect(rendererVisibilityKnownPtys.has('pty-hidden')).toBe(false)

    // Subsequent webContents `destroyed` must not promote pty-hidden or double-ack pty-vis.
    main1.destroy()
    expect(fakeProvider.backgrounded).toEqual([
      { id: 'pty-hidden', background: true },
      { id: 'pty-vis', background: false }
    ])
    expect(fakeProvider.acks).toEqual([{ id: 'pty-vis', chars: 'inflight'.length }])

    // Order B (destroyed-before-closed) on main2 produces the same daemon backgrounded state.
    attachMainPtyWindow(main2.asDelivery())
    ipc.emitFrom(main2.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(main2.webContents, 'pty:setRendererPtyVisible', {
      id: 'pty-hidden',
      visible: false
    })
    const bgCountBefore = fakeProvider.backgrounded.length
    main2.destroy()
    detachMainPtyWindow(main2.asDelivery())
    expect(fakeProvider.backgrounded.slice(bgCountBefore)).toEqual([])
  })

  it('keeps every terminal attached and delivering across one-window close and Dock reopen', () => {
    const main1 = new FakeWindow()
    const main2 = new FakeWindow()
    const { ipc, session, fakeProvider } = setupInstalledPtyHarness([main1, main2])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ptyOwnership.set('pty-2', LOCAL_EXECUTION_HOST_ID)

    // Boot single window and stream output on two terminals, with pty-1 paused by backlog.
    attachMainPtyWindow(main1.asDelivery())
    ipc.emitFrom(main1.webContents, 'pty:rendererDispatcherReady')
    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'boot-1' }, 6)
    session.acceptPtyDataForRenderer({ id: 'pty-2', data: 'boot-2' }, 6)
    session.flushPendingData()
    expect(main1.webContents.dataChunks()).toEqual(['boot-1', 'boot-2'])

    session.producerFlowControl.update('pty-1', 2 * 1024 * 1024)
    expect(fakeProvider.paused).toContain('pty-1')

    // Close the sole window: producers are released and windowless output drops without queueing.
    main1.destroy()
    detachMainPtyWindow(main1.asDelivery())
    expect(session.ptyWindowHolders.hasAnyLiveWindow()).toBe(false)
    expect(fakeProvider.resumed).toContain('pty-1')

    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'while-closed-1' }, 20)
    session.acceptPtyDataForRenderer({ id: 'pty-2', data: 'while-closed-2' }, 20)
    expect(session.pendingData.size).toBe(0)

    // Reopen from Dock: same process-lifetime session, new slot starts not ready, output queues until handshake.
    expect(installPtyIpc()).toBe(session)
    attachMainPtyWindow(main2.asDelivery())
    expect(session.ptyWindowHolders.getDefaultSlot()?.dispatcherReady).toBe(false)

    session.acceptPtyDataForRenderer({ id: 'pty-1', data: 'after-reopen-1' }, 34)
    session.acceptPtyDataForRenderer({ id: 'pty-2', data: 'after-reopen-2' }, 34)
    session.flushPendingData()
    expect(main2.webContents.dataChunks()).toEqual([])

    // Dispatcher ready releases queued output for every terminal and writes succeed.
    ipc.emitFrom(main2.webContents, 'pty:rendererDispatcherReady')
    session.flushPendingData()
    expect(main2.webContents.dataChunks()).toEqual(['after-reopen-1', 'after-reopen-2'])
    expect(ipc.invokeFrom(main2.webContents, 'pty:writeAccepted', driveWrite('pty-1', 'k1'))).toBe(
      true
    )
    expect(ipc.invokeFrom(main2.webContents, 'pty:writeAccepted', driveWrite('pty-2', 'k2'))).toBe(
      true
    )
    expect(fakeProvider.writes).toEqual([
      { id: 'pty-1', data: 'k1' },
      { id: 'pty-2', data: 'k2' }
    ])
  })

  it('orders large multi-chunk heldInput ahead of new-window writes and logs/notifies refused heldInput (N2)', async () => {
    const windowB = new FakeWindow()
    const { ipc, main, fakeProvider } = setupHarness([windowB])
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ptyOwnership.set('pty-2', LOCAL_EXECUTION_HOST_ID)
    ptyOwnership.set('pty-3', LOCAL_EXECUTION_HOST_ID)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1. Large multi-chunk heldInput (> 16 KiB) yields across chunks; new-window writes must not overtake it.
      const largePaste =
        'A'.repeat(TERMINAL_INPUT_CHUNK_MAX_BYTES + 100) +
        'B'.repeat(TERMINAL_INPUT_CHUNK_MAX_BYTES + 100)
      const refusedLarge: HeldInputRefusedNotice[] = []
      expect(
        movePtyToWindow('pty-1', windowB.asDelivery(), {
          heldInput: [{ data: largePaste, inputKind: 'driving' }],
          onHeldInputRefused: (notice) => refusedLarge.push(notice)
        })
      ).toBe(true)

      // Immediately send writes from windowB before setImmediate drains remaining heldInput chunks.
      ipc.emitFrom(windowB.webContents, 'pty:write', driveWrite('pty-1', '-after-1'))
      const acceptedPromise = ipc.invokeFrom(
        windowB.webContents,
        'pty:writeAccepted',
        driveWrite('pty-1', '-after-2')
      )
      await expect(Promise.resolve(acceptedPromise)).resolves.toBe(true)

      expect(
        fakeProvider.writes
          .filter((entry) => entry.id === 'pty-1')
          .map((entry) => entry.data)
          .join('')
      ).toBe(`${largePaste}-after-1-after-2`)
      expect(refusedLarge).toEqual([])
      expect(main.webContents.sentOn('pty:heldInputRefused')).toEqual([])
      expect(warnSpy).not.toHaveBeenCalled()

      // 2. Refused heldInput (provider returns false) logs once and notifies the sender window + callback.
      fakeProvider.state.refuseWrites = true
      const refusedNotices: HeldInputRefusedNotice[] = []
      expect(
        movePtyToWindow('pty-2', windowB.asDelivery(), {
          heldInput: [{ data: 'refused-keys', inputKind: 'driving' }],
          onHeldInputRefused: (notice) => refusedNotices.push(notice)
        })
      ).toBe(true)
      fakeProvider.state.refuseWrites = false

      expect(refusedNotices).toEqual([
        { id: 'pty-2', chars: 'refused-keys'.length, reason: 'write_refused' }
      ])
      expect(main.webContents.sentOn('pty:heldInputRefused')).toEqual([
        { id: 'pty-2', chars: 'refused-keys'.length, reason: 'write_refused' }
      ])
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 3. Oversized heldInput (> TERMINAL_INPUT_MAX_BYTES) logs once, notifies sender with too_large,
      //    and does not block subsequent normal writes from the new window.
      const oversized = 'Z'.repeat(TERMINAL_INPUT_MAX_BYTES + 1)
      const oversizedNotices: HeldInputRefusedNotice[] = []
      expect(
        movePtyToWindow('pty-3', windowB.asDelivery(), {
          heldInput: [{ data: oversized, inputKind: 'driving' }],
          onHeldInputRefused: (notice) => oversizedNotices.push(notice)
        })
      ).toBe(true)

      expect(oversizedNotices).toEqual([
        { id: 'pty-3', chars: oversized.length, reason: 'too_large' }
      ])
      expect(main.webContents.sentOn('pty:heldInputRefused')).toEqual([
        { id: 'pty-2', chars: 'refused-keys'.length, reason: 'write_refused' },
        { id: 'pty-3', chars: oversized.length, reason: 'too_large' }
      ])
      expect(warnSpy).toHaveBeenCalledTimes(2)
      expect(
        ipc.invokeFrom(windowB.webContents, 'pty:writeAccepted', driveWrite('pty-3', 'still-works'))
      ).toBe(true)
      expect(fakeProvider.writes.filter((entry) => entry.id === 'pty-3')).toEqual([
        { id: 'pty-3', data: 'still-works' }
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })
})
