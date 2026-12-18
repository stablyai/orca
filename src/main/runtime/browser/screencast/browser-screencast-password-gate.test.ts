import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const contents = new Map<number, EventEmitter & { isDestroyed: () => boolean }>()
vi.mock('electron', () => ({
  webContents: { fromId: (id: number) => contents.get(id) }
}))

import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame,
  readBrowserScreencastFrameSeq
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  browserPasswordAgentPageBlocked,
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
  withholdFrames: ((frame: Uint8Array) => boolean) | undefined,
  send: () => boolean | 'backlogged' = () => true
): { subscriber: ActiveBrowserScreencastSubscriber; sent: number[] } {
  const sent: number[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: frame delivery reads only these fields of a subscriber.
  const subscriber = {
    sendBinary: (bytes: Uint8Array) => {
      const result = send()
      if (result === true) {
        sent.push(readBrowserScreencastFrameSeq(bytes)!)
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

/** Frame `n`, with the clean mark of a capture asked for after `cleanMark` was handed out. */
const frame = (n: number, cleanMark?: number): Uint8Array =>
  encodeBrowserScreencastFrame({
    opcode: BrowserScreencastOpcode.Frame,
    seq: n,
    format: 'jpeg',
    metadata: cleanMark === undefined ? {} : { cleanMark },
    image: Uint8Array.of(n)
  })

/**
 * Hands out clean marks the way the runtime does: each capture asked for gets the next mark, and
 * answers with it once its frame went out (`answer`), or with nothing if it never landed.
 */
function cleanFrames(): {
  request: () => Promise<number | null>
  asked: number[]
  answer: (mark: number, landed?: boolean) => Promise<void>
} {
  const asked: number[] = []
  const answers = new Map<number, (mark: number | null) => void>()
  return {
    asked,
    request: () => {
      const mark = asked.length + 1
      asked.push(mark)
      const { promise, resolve } = Promise.withResolvers<number | null>()
      answers.set(mark, resolve)
      return promise
    },
    answer: async (mark, landed = true) => {
      answers.get(mark)?.(landed ? mark : null)
      for (let i = 0; i < 3; i++) {
        await Promise.resolve()
      }
    }
  }
}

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
    const clean = cleanFrames()
    expect(() => browserScreencastPasswordGate(7, true, clean.request)).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    expect(browserScreencastPasswordGate(7, false, clean.request)).toBeUndefined()
  })

  it('gets no frame while a fill blocks the page, and frames again after it loads another', async () => {
    const page = tab(8)
    const clean = cleanFrames()
    const withhold = browserScreencastPasswordGate(8, true, clean.request)
    const { subscriber, sent } = viewer(withhold)
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    markBrowserPasswordAgentFilled(8, FILLED)
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    deliverScreencastSubscriberFrame(subscriber, frame(3))
    expect(subscriber.pendingFrame).toBeNull()
    page.emit('did-navigate')
    await vi.waitFor(() => expect(browserPasswordAgentPageBlocked(8)).toBe(false))
    // The first frame after the block asks for a clean capture and waits for it.
    deliverScreencastSubscriberFrame(subscriber, frame(4))
    expect(clean.asked).toEqual([1])
    // The capture's own frame comes before its mark, so it is withheld and one more is asked for.
    deliverScreencastSubscriberFrame(subscriber, frame(5, 1))
    await clean.answer(1)
    expect(clean.asked).toEqual([1, 2])
    deliverScreencastSubscriberFrame(subscriber, frame(6, 2))
    deliverScreencastSubscriberFrame(subscriber, frame(7, 2))
    expect(sent).toEqual([1, 6, 7])
  })

  it("takes only the newest block's capture, and a frame that comes after its mark needs no other", async () => {
    const page = tab(12)
    const clean = cleanFrames()
    const { subscriber, sent } = viewer(browserScreencastPasswordGate(12, true, clean.request))
    markBrowserPasswordAgentFilled(12, FILLED)
    page.emit('did-navigate')
    await vi.waitFor(() => expect(browserPasswordAgentPageBlocked(12)).toBe(false))
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    // Another block starts and ends while the first capture is out.
    markBrowserPasswordAgentFilled(12, FILLED)
    page.emit('did-navigate')
    await vi.waitFor(() => expect(browserPasswordAgentPageBlocked(12)).toBe(false))
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    expect(clean.asked).toEqual([1, 2])
    await clean.answer(1)
    deliverScreencastSubscriberFrame(subscriber, frame(3, 1))
    expect(sent).toEqual([])
    await clean.answer(2)
    deliverScreencastSubscriberFrame(subscriber, frame(4, 2))
    expect(sent).toEqual([4])
    expect(clean.asked).toEqual([1, 2])
  })

  it('withholds a frame the pacer held from the filled page until a capture after the block', async () => {
    vi.useFakeTimers()
    const page = tab(11)
    const clean = cleanFrames()
    const { subscriber, sent } = viewer(browserScreencastPasswordGate(11, true, clean.request))
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    // No frame reaches the gate during the block: the pacer held the one the filled page drew.
    markBrowserPasswordAgentFilled(11, FILLED)
    page.emit('did-navigate')
    await vi.advanceTimersByTimeAsync(0)
    expect(browserPasswordAgentPageBlocked(11)).toBe(false)
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    // A capture asked for before the block does not count either.
    deliverScreencastSubscriberFrame(subscriber, frame(3, 0))
    expect(sent).toEqual([1])
    expect(clean.asked).toEqual([1])
    // A capture still out is not asked for again; one that never lands is.
    await vi.advanceTimersByTimeAsync(1000)
    deliverScreencastSubscriberFrame(subscriber, frame(4))
    expect(clean.asked).toEqual([1])
    await clean.answer(1, false)
    deliverScreencastSubscriberFrame(subscriber, frame(5))
    expect(clean.asked).toEqual([1, 2])
    deliverScreencastSubscriberFrame(subscriber, frame(6, 1))
    deliverScreencastSubscriberFrame(subscriber, frame(7, 2))
    await clean.answer(2)
    expect(clean.asked).toEqual([1, 2, 3])
    deliverScreencastSubscriberFrame(subscriber, frame(8, 3))
    expect(sent).toEqual([1, 8])
  })

  it('drops a frame held for a busy socket once a fill blocks the page, instead of sending it later', async () => {
    vi.useFakeTimers()
    const page = tab(9)
    const clean = cleanFrames()
    const withhold = browserScreencastPasswordGate(9, true, clean.request)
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
    expect(browserPasswordAgentPageBlocked(9)).toBe(false)
    expect(sent).toEqual([])
    deliverScreencastSubscriberFrame(subscriber, frame(2))
    deliverScreencastSubscriberFrame(subscriber, frame(3, 1))
    await clean.answer(1)
    deliverScreencastSubscriberFrame(subscriber, frame(4, 2))
    expect(sent).toEqual([4])
  })

  it("leaves a person's viewer alone", () => {
    tab(10)
    markBrowserPasswordAgentFilled(10, FILLED)
    const { subscriber, sent } = viewer(
      browserScreencastPasswordGate(10, false, cleanFrames().request)
    )
    deliverScreencastSubscriberFrame(subscriber, frame(1))
    expect(sent).toEqual([1])
  })
})
