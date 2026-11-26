import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPtyIpcSession, type PtyRendererDelivery } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { updateHiddenRendererPtyClaim } from './hidden-transition'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  setRendererPtyDeliveryInterest
} from './pty-hidden-delivery-gate'
import { PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS } from './constants'
import { invalidatePendingPtyDrainPolicy } from './visibility-state'

const PTY_ID = 'pty-query-owner'
const QUERIES = '\x1b[6n\x1b[c'

function createSession() {
  const send = vi.fn()
  // SAFETY: delivery reads only these members; vi.fn() cannot match WebContents' overloaded on/removeListener.
  const mainWindow = {
    isDestroyed: () => false,
    isFocused: () => true,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: { id: 1, isDestroyed: () => false, send, on: vi.fn(), removeListener: vi.fn() }
  } as unknown as PtyRendererDelivery
  const session = createPtyIpcSession({ mainWindow })
  wirePtyIpcSession(session)
  session.rendererPtyDispatcherReady = true
  return { session, send }
}

function queueBehindFullCreditWindow(session: ReturnType<typeof createSession>['session']): void {
  session.sendPtyDataToRenderer(PTY_ID, {
    id: PTY_ID,
    data: 'x'.repeat(PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  })
  session.acceptPtyDataForRenderer({ id: PTY_ID, data: `prompt ${QUERIES}` }, undefined)
  expect(session.pendingData.get(PTY_ID)).toBeDefined()
}

function releaseCreditAndFlush(session: ReturnType<typeof createSession>['session']): void {
  session.applyCumulativeAck(PTY_ID, PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  session.pendingData.reactivateBlocked()
  vi.runAllTimers()
}

function renderedQueryCount(send: ReturnType<typeof vi.fn>): number {
  return send.mock.calls.filter(
    ([channel, payload]) => channel === 'pty:data' && String(payload.data).includes('\x1b[6n')
  ).length
}

describe('queued renderer-owned queries across a hidden flip', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    _resetHiddenRendererPtyDeliveryGateForTest()
  })
  afterEach(() => {
    vi.useRealTimers()
    _resetHiddenRendererPtyDeliveryGateForTest()
  })

  it('delivers queries queued while visible when the pane hides before the flush', () => {
    const { session, send } = createSession()
    queueBehindFullCreditWindow(session)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
    releaseCreditAndFlush(session)
    expect(renderedQueryCount(send)).toBe(1)
  })

  it('delivers queries queued for a hidden sidecar when its interest ends before the flush', () => {
    const { session, send } = createSession()
    setRendererPtyDeliveryInterest(PTY_ID, true)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
    queueBehindFullCreditWindow(session)
    setRendererPtyDeliveryInterest(PTY_ID, false)
    invalidatePendingPtyDrainPolicy(PTY_ID)
    releaseCreditAndFlush(session)
    expect(renderedQueryCount(send)).toBe(1)
  })
})
