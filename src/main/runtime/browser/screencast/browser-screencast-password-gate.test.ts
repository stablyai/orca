import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const contents = new Map<number, EventEmitter & { isDestroyed: () => boolean }>()
vi.mock('electron', () => ({
  webContents: { fromId: (id: number) => contents.get(id) }
}))

import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  markBrowserPasswordAgentFilled,
  resetBrowserPasswordAgentPageGuardsForTests
} from '../../../browser-passwords/browser-password-agent-page-guard'
import { browserScreencastPasswordGate } from './browser-screencast-password-gate'
import { deliverScreencastSubscriberFrame } from './browser-screencast-subscriber-frame-delivery'
import type { ActiveBrowserScreencastSubscriber } from './browser-screencast-contracts'
import { INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY } from './browser-screencast-ghost-subscriber-eviction'

// Made up for these tests only.
const FILLED = 'e2e-Vt9kq-lantern-4417-zz'

function tab(id: number): EventEmitter {
  const emitter = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  contents.set(id, emitter)
  return emitter
}

function viewer(
  withholdFrames: (() => boolean) | undefined,
  send: () => boolean | 'backlogged' = () => true
): { subscriber: ActiveBrowserScreencastSubscriber; sent: number[] } {
  const sent: number[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: frame delivery reads only these fields of a subscriber.
  const subscriber = {
    sendBinary: (bytes: Uint8Array) => {
      const result = send()
      if (result === true) {
        sent.push(bytes[0]!)
      }
      return result
    },
    pendingFrame: null,
    pendingFrameRetry: null,
    delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
    frameCredit: null,
    stopViewerEvents: null,
    ...(withholdFrames ? { withholdFrames } : {})
  } as unknown as ActiveBrowserScreencastSubscriber
  return { subscriber, sent }
}

const frame = (n: number): Uint8Array => Uint8Array.of(n, 0, 0, 0)

describe("an agent's screencast of a page with a filled password", () => {
  beforeEach(() => {
    contents.clear()
    // The page loaded after the sign-in answers that Orca did not fill it.
    resetBrowserPasswordAgentPageGuardsForTests(async () => false)
  })
  afterEach(() => vi.useRealTimers())

  it('cannot start while the fill blocks the page; a person can still watch', () => {
    tab(7)
    markBrowserPasswordAgentFilled(7, FILLED)
    expect(() => browserScreencastPasswordGate(7, true)).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    expect(browserScreencastPasswordGate(7, false)).toBeUndefined()
  })

  it('gets no frame while a fill blocks the page, and frames again after it loads another', async () => {
    const page = tab(8)
    const withhold = browserScreencastPasswordGate(8, true)
    const { subscriber, sent } = viewer(withhold)
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    markBrowserPasswordAgentFilled(8, FILLED)
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    deliverScreencastSubscriberFrame(subscriber, frame(3))
    expect(subscriber.pendingFrame).toBeNull()
    page.emit('did-navigate')
    await vi.waitFor(() => expect(withhold?.()).toBe(false))
    deliverScreencastSubscriberFrame(subscriber, frame(4))
    expect(sent).toEqual([1, 4])
  })

  it('drops a frame held for a busy socket once a fill blocks the page, instead of sending it later', async () => {
    vi.useFakeTimers()
    const page = tab(9)
    const withhold = browserScreencastPasswordGate(9, true)
    let socket: 'busy' | 'free' = 'busy'
    const { subscriber, sent } = viewer(withhold, () => (socket === 'busy' ? 'backlogged' : true))
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    expect(subscriber.pendingFrame).not.toBeNull()
    markBrowserPasswordAgentFilled(9, FILLED)
    socket = 'free'
    await vi.advanceTimersByTimeAsync(50)
    expect(subscriber.pendingFrame).toBeNull()
    page.emit('did-navigate')
    await vi.advanceTimersByTimeAsync(50)
    expect(withhold?.()).toBe(false)
    expect(sent).toEqual([])
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    expect(sent).toEqual([2])
  })

  it("leaves a person's viewer alone", () => {
    tab(10)
    markBrowserPasswordAgentFilled(10, FILLED)
    const { subscriber, sent } = viewer(browserScreencastPasswordGate(10, false))
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    expect(sent).toEqual([1])
  })
})
