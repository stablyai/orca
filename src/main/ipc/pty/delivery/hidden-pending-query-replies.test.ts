import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { createPtyIpcSession, type PtyIpcSession } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { updateHiddenRendererPtyClaim } from './hidden-transition'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  setRendererPtyDeliveryInterest
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { FakeWindow } from './pty-window-holder-test-harness'
import { PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS } from '../../../pty/delivery/constants'
import { invalidatePendingPtyDrainPolicy } from '../../../pty/delivery/visibility-state'

const PTY_ID = 'pty-query-owner'
const QUERIES = '\x1b[c\x1b[6n'
const QUERIES_ONLY = [{ id: PTY_ID, data: QUERIES, droppedOutput: true }]

function createSession(remoteViewAnswers = false) {
  const window = new FakeWindow()
  const runtime = new OrcaRuntimeService()
  if (remoteViewAnswers) {
    runtime.parts.views.registerRemoteTerminalViewSubscriber(PTY_ID)
  }
  const session = createPtyIpcSession({ mainWindow: window.asDelivery(), runtime })
  wirePtyIpcSession(session)
  session.ptyWindowHolders.getDefaultSlot()!.dispatcherReady = true
  return { session, sentData: () => window.webContents.sentOn('pty:data') }
}

function queueBehindFullCreditWindow(session: PtyIpcSession, data = `prompt ${QUERIES}`): void {
  session.sendPtyDataToRenderer(PTY_ID, {
    id: PTY_ID,
    data: 'x'.repeat(PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  })
  session.acceptPtyDataForRenderer({ id: PTY_ID, data }, undefined)
  expect(session.pendingData.get(PTY_ID)).toBeDefined()
}

function releaseCreditAndFlush(session: PtyIpcSession): void {
  session.applyCumulativeAck(PTY_ID, PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  session.pendingData.reactivateBlocked()
  vi.runAllTimers()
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

  it.each([
    ['a mounted pane hides', { retainTail: true }, false, QUERIES_ONLY],
    ['a parked tab has no terminal to answer from', { retainTail: false }, false, []],
    ['a remote view answers them itself', { retainTail: true }, true, []]
  ])('settles queries queued while visible when %s', (_label, claim, remoteViewAnswers, sent) => {
    const { session, sentData } = createSession(remoteViewAnswers)
    queueBehindFullCreditWindow(session)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true, ...claim })
    releaseCreditAndFlush(session)
    expect(sentData().slice(1)).toEqual(sent)
  })

  it('keeps queries when a hidden pane stops retaining graphics', () => {
    const { session, sentData } = createSession()
    const hidden = { id: PTY_ID, hidden: true, retainTail: true }
    updateHiddenRendererPtyClaim(session, { ...hidden, retainGraphics: true })
    queueBehindFullCreditWindow(session)
    updateHiddenRendererPtyClaim(session, hidden)
    releaseCreditAndFlush(session)
    expect(sentData().slice(1)).toEqual(QUERIES_ONLY)
  })

  it('keeps queries when a hidden sidecar releases interest before the flush', () => {
    const { session, sentData } = createSession()
    setRendererPtyDeliveryInterest(PTY_ID, true)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true, retainTail: true })
    queueBehindFullCreditWindow(session)
    setRendererPtyDeliveryInterest(PTY_ID, false)
    invalidatePendingPtyDrainPolicy(PTY_ID)
    releaseCreditAndFlush(session)
    expect(sentData().slice(1)).toEqual(QUERIES_ONLY)
  })
})
