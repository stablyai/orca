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
import { extractDroppedPtyQueryBytes, mayContainDroppedPtyQuery } from './pending'
import { shouldModelAnswerHiddenPtyQueries } from '../../../runtime/terminal/output/terminal-model-query-authority'

const PTY_ID = 'pty-query-owner'
const QUERIES = '\x1b[c\x1b[6n'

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

function queueBehindFullCreditWindow(
  session: ReturnType<typeof createSession>['session'],
  data = `prompt ${QUERIES}`
): void {
  session.sendPtyDataToRenderer(PTY_ID, {
    id: PTY_ID,
    data: 'x'.repeat(PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  })
  session.acceptPtyDataForRenderer({ id: PTY_ID, data }, undefined)
  expect(session.pendingData.get(PTY_ID)).toBeDefined()
}

function releaseCreditAndFlush(session: ReturnType<typeof createSession>['session']): void {
  session.applyCumulativeAck(PTY_ID, PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS)
  session.pendingData.reactivateBlocked()
  vi.runAllTimers()
}

function sentAfterCreditWindow(send: ReturnType<typeof vi.fn>): { data: string }[] {
  return send.mock.calls
    .filter(([channel]) => channel === 'pty:data')
    .map(([, payload]) => payload)
    .slice(1)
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
    ['while visible', false],
    ['while retaining graphics', true]
  ])(
    'sends only the queries queued %s when the pane drops before the flush',
    (_label, retainingGraphics) => {
      const { session, send } = createSession()
      if (retainingGraphics) {
        updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true, retainGraphics: true })
      }
      queueBehindFullCreditWindow(session)
      updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
      releaseCreditAndFlush(session)
      expect(sentAfterCreditWindow(send)).toEqual([
        expect.objectContaining({ data: QUERIES, droppedOutput: true })
      ])
    }
  )

  it('sends only the queued queries when a hidden sidecar releases interest before the flush', () => {
    const { session, send } = createSession()
    setRendererPtyDeliveryInterest(PTY_ID, true)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
    queueBehindFullCreditWindow(session)
    setRendererPtyDeliveryInterest(PTY_ID, false)
    invalidatePendingPtyDrainPolicy(PTY_ID)
    releaseCreditAndFlush(session)
    expect(sentAfterCreditWindow(send)).toEqual([
      expect.objectContaining({ data: QUERIES, droppedOutput: true })
    ])
  })

  it('drops a query-free entry without a sentinel', () => {
    const { session, send } = createSession()
    queueBehindFullCreditWindow(session, '\x1b[1mprompt\x1b[0m\x1b[2 q')
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
    expect(session.pendingData.get(PTY_ID)).toBeUndefined()
    releaseCreditAndFlush(session)
    expect(sentAfterCreditWindow(send)).toEqual([])
  })

  it('delivers queries queued for a hidden sidecar once, from the renderer, when the pane is revealed', () => {
    const { session, send } = createSession()
    setRendererPtyDeliveryInterest(PTY_ID, true)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: true })
    expect(
      shouldModelAnswerHiddenPtyQueries({
        ptyId: PTY_ID,
        settings: undefined,
        hasRemoteViewSubscriber: false
      })
    ).toBe(false)
    queueBehindFullCreditWindow(session)
    updateHiddenRendererPtyClaim(session, { id: PTY_ID, hidden: false })
    releaseCreditAndFlush(session)
    expect(sentAfterCreditWindow(send)).toEqual([
      expect.objectContaining({ data: `prompt ${QUERIES}` })
    ])
  })
})

describe('mayContainDroppedPtyQuery', () => {
  it('matches every query the salvage keeps', () => {
    const queries = [
      '\x1b[c',
      '\x1b[0c',
      '\x1b[>c',
      '\x1b[=0c',
      '\x1b[\nc',
      '\x1b[5n',
      '\x1b[6n',
      '\x1b[>q',
      '\x1b[14t',
      '\x1b[16t',
      '\x1b[?2026$p',
      '\x1b]10;?\x07',
      '\x1b]11;?\x1b\\'
    ]
    for (const query of queries) {
      const data = `\x1b[1mout\x1b[0m${query}tail`
      expect(extractDroppedPtyQueryBytes(data)).not.toBe('')
      expect(mayContainDroppedPtyQuery(data)).toBe(true)
    }
  })

  it('skips ordinary styled output', () => {
    expect(
      mayContainDroppedPtyQuery('\x1b[38;5;1mred\x1b[0m\x1b[2K\x1b[1G\x1b[?25l\x1b]0;title\x07')
    ).toBe(false)
  })
})
