import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  TERMINAL_INPUT_CHUNK_MAX_BYTES,
  TERMINAL_INPUT_MAX_BYTES
} from '#shared/terminal/input/terminal-input'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { installPtyKillIpcHandler } from '../ipc/renderer-kill'
import { attachPaneView } from '../ipc/attach-pane'
import { disposePtyIpc } from '../register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { ptyIncarnationById, ptyOwnership } from '../../../providers/pty/ownership-state'
import {
  activeRendererPtys,
  interactiveOutputCharsByPty,
  lastInputAtByPty,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from '../../../pty/delivery/visibility-state'
import { _resetHiddenRendererPtyDeliveryGateForTest } from '../../../pty/delivery/pty-hidden-delivery-gate'
import {
  disposeActivePtyWindowHolders,
  movePtyToWindow,
  resolvePtyHolderWindow,
  type HeldInputRefusedNotice
} from './pty-window-holder'
import {
  driveWrite,
  fakeInvokeEvent,
  FakeWindow,
  setupHarness
} from './pty-window-holder-test-harness'

describe('PTY per-window holder, delivery, input, and view-state invariants', () => {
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

  it('enforces holder checks on pty:kill, pty:killFenced, and pty:attachPane', async () => {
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
      parts: {
        mobileTerminals: {
          settledPaneForAttach: vi.fn(async () => ({
            ptyId: 'pty-1',
            consumed: false,
            start: null
          }))
        },
        window: { windowOwnership: undefined }
      }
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

  it('orders large multi-chunk heldInput ahead of new-window writes and logs/notifies refused heldInput', async () => {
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
