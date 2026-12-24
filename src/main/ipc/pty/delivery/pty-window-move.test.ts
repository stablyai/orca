import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPtyHostBindings } from '../pty-host-bindings'
import { attachMainPtyWindow, detachMainPtyWindow, disposePtyIpc } from '../register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { _resetHiddenRendererPtyDeliveryGateForTest } from './pty-hidden-delivery-gate'
import { disposeActivePtyWindowHolders, movePtyToWindow } from './pty-window-holder'
import { FakeWindow, setupInstalledPtyHarness } from './pty-window-holder-test-harness'
import {
  activeRendererPtys,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './visibility-state'

describe('movePtyToWindow allowUnheldFallback', () => {
  const originalLocalProvider = getLocalPtyProvider()

  beforeEach(() => {
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    disposePtyIpc()
    disposeActivePtyWindowHolders()
    setLocalPtyProvider(originalLocalProvider)
    setPtyHostBindings({})
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
  })

  it('releases flow control, clears pending state, and avoids foreground resync when main is closed', () => {
    vi.useFakeTimers()
    const main1 = new FakeWindow()
    const windowB = new FakeWindow()
    const { ipc, session, fakeProvider } = setupInstalledPtyHarness([main1, windowB])
    attachMainPtyWindow(main1.asDelivery())
    ipc.emitFrom(main1.webContents, 'pty:rendererDispatcherReady')
    ipc.emitFrom(windowB.webContents, 'pty:rendererDispatcherReady')

    expect(movePtyToWindow('pty-b', windowB.asDelivery())).toBe(true)
    ipc.emitFrom(windowB.webContents, 'pty:setRendererPtyVisible', { id: 'pty-b', visible: false })
    expect(fakeProvider.backgrounded.at(-1)).toEqual({ id: 'pty-b', background: true })

    session.sendPtyDataToRenderer('pty-b', { id: 'pty-b', data: 'inflight' })
    session.setPendingPtyData('pty-b', { data: 'queued' })
    session.pendingOverflowMarkedPtys.add('pty-b')
    session.rendererDeliveryRestoreNeededPtys.add('pty-b')
    session.schedulePendingDataFlush(1000)
    session.producerFlowControl.update('pty-b', 2 * 1024 * 1024)
    expect(fakeProvider.paused).toContain('pty-b')

    main1.destroy()
    detachMainPtyWindow(main1.asDelivery())
    const bgCountBefore = fakeProvider.backgrounded.length

    expect(movePtyToWindow('pty-b', null, { allowUnheldFallback: true })).toBe(true)

    expect(session.ptyWindowHolders.resolveLiveSlot('pty-b')).toBeNull()
    expect(fakeProvider.resumed).toContain('pty-b')
    expect(fakeProvider.backgrounded.slice(bgCountBefore)).toEqual([])
    expect(fakeProvider.acks).toEqual([{ id: 'pty-b', chars: 'inflight'.length }])
    expect(session.pendingData.get('pty-b')).toBeUndefined()
    expect(session.pendingOverflowMarkedPtys.has('pty-b')).toBe(false)
    expect(session.rendererDeliveryRestoreNeededPtys.has('pty-b')).toBe(false)
    expect(session.flushTimer).toBeNull()
  })
})
