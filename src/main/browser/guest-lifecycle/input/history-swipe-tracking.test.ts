import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  HISTORY_SWIPE_WHEEL_CHANNEL,
  type HistorySwipeDirection
} from '../../../../shared/history-swipe/history-swipe-gesture'
import type { MacTrackpadLiftKind } from './macos-trackpad-lift'

const { enabled } = vi.hoisted(() => ({ enabled: vi.fn(() => true) }))
vi.mock('electron', () => ({
  systemPreferences: { isSwipeTrackingFromScrollEventsEnabled: enabled }
}))
const liftListeners = new Set<(kind: MacTrackpadLiftKind) => void>()
vi.mock('./macos-trackpad-lift', () => ({
  onMacTrackpadLift: (listener: (kind: MacTrackpadLiftKind) => void) => {
    liftListeners.add(listener)
    return () => liftListeners.delete(listener)
  }
}))
import { routeHistorySwipe, trackHistorySwipe } from './history-swipe-tracking'

const lift = (kind: MacTrackpadLiftKind = 'lift'): void =>
  liftListeners.forEach((listener) => listener(kind))

function fixture(
  page?: { canGoBack: boolean },
  options?: { canNavigate?: (direction: HistorySwipeDirection) => boolean }
) {
  const emitter = new EventEmitter()
  const frame = {}
  let activeId: number | null = null
  let contentsDestroyed = false
  let guestDestroyed = false
  const sent: unknown[][] = []
  const lockedIds: number[] = []
  const contents = Object.assign(emitter, {
    mainFrame: frame,
    isDestroyed: () => contentsDestroyed,
    send: (channel: string, id: number | null) => {
      if (channel === HISTORY_SWIPE_GESTURE_CHANNEL) {
        activeId = id
      }
      if (channel === HISTORY_SWIPE_LOCK_CHANNEL && typeof id === 'number') {
        lockedIds.push(id)
      }
    }
  })
  const renderer = { isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) }
  const guest = {
    isDestroyed: () => guestDestroyed,
    get navigationHistory() {
      if (guestDestroyed) {
        throw new Error('Object has been destroyed')
      }
      return { canGoBack: () => page?.canGoBack ?? true, canGoForward: () => true }
    }
  }
  let suppressed = false
  const cleanup = trackHistorySwipe({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements every WebContents member the tracker uses.
    contents: contents as unknown as Electron.WebContents,
    isSuppressed: () => suppressed,
    canNavigate: options?.canNavigate,
    onUpdate: (update) =>
      routeHistorySwipe(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing only calls isDestroyed and send.
        renderer as unknown as Electron.WebContents,
        update,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing only reads isDestroyed and navigationHistory.
        page ? { guest: guest as unknown as Electron.WebContents, browserPageId: 'p1' } : undefined
      )
  })
  return {
    emitter,
    sent,
    lockedIds,
    navigations: () => sent.filter(([channel]) => channel !== 'ui:historySwipe'),
    cleanup,
    suppress: () => void (suppressed = true),
    destroyGuest: () => {
      guestDestroyed = true
    },
    destroyContents: () => {
      contentsDestroyed = true
      emitter.emit('destroyed')
    },
    input: (type: string) => emitter.emit('input-event', {}, { type }),
    wheel: (overrides: Record<string, unknown> = {}, fromChildFrame = false) =>
      emitter.emit(
        'ipc-message',
        { senderFrame: fromChildFrame ? {} : frame },
        HISTORY_SWIPE_WHEEL_CHANNEL,
        {
          gestureId: activeId,
          deltaX: -120,
          deltaY: 0,
          blocked: false,
          ...overrides
        }
      )
  }
}

describe('history swipe tracking', () => {
  afterEach(() => vi.unstubAllGlobals())
  beforeEach(() => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    enabled.mockReturnValue(true)
  })

  it('navigates once at gestureScrollEnd or fling, never while armed fingers are down, and cancels on blur', () => {
    const f = fixture()
    f.wheel()
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -60 })
    f.wheel({ deltaX: -70 })
    expect(f.navigations()).toEqual([])
    f.input('gestureScrollEnd')
    expect(f.sent).toEqual([
      ['ui:historySwipe', { direction: 'back', progress: 0.5, browserPageId: null }],
      ['ui:historySwipe', { direction: 'back', progress: 130 / 120, browserPageId: null }],
      ['ui:historySwipe', null],
      ['ui:worktreeHistoryNavigate', 'back']
    ])

    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    f.input('gestureFlingStart')
    f.wheel({ deltaX: -120 })
    f.input('gestureScrollEnd')
    expect(f.navigations()).toHaveLength(2)

    f.sent.length = 0
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    f.emitter.emit('blur')
    f.input('gestureScrollEnd')
    expect(f.sent.at(-1)).toEqual(['ui:historySwipe', null])
    expect(f.navigations()).toEqual([])
  })

  it('navigates the moment the fingers lift, without waiting for momentum or gestureScrollEnd', () => {
    const f = fixture()
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    expect(f.navigations()).toEqual([])
    lift()
    expect(f.navigations()).toEqual([['ui:worktreeHistoryNavigate', 'back']])
    f.wheel({ deltaX: -200 })
    f.input('gestureScrollEnd')
    expect(f.navigations()).toHaveLength(1)
    const subscribed = liftListeners.size
    f.cleanup()
    expect(liftListeners.size).toBe(subscribed - 1)
  })

  it('hides the arrow without navigating when released short of the threshold', () => {
    const f = fixture()
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: 60 })
    f.input('gestureScrollEnd')
    expect(f.sent).toEqual([
      ['ui:historySwipe', { direction: 'forward', progress: 0.5, browserPageId: null }],
      ['ui:historySwipe', null]
    ])
  })

  it("routes a page's swipe to that page when it has history, and falls through to app history otherwise", () => {
    const f = fixture({ canGoBack: false })
    f.input('gestureScrollBegin')
    f.wheel()
    f.input('gestureScrollEnd')
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: 120 })
    f.input('gestureScrollEnd')
    expect(f.sent).toEqual([
      ['ui:historySwipe', { direction: 'back', progress: 1, browserPageId: null }],
      ['ui:historySwipe', null],
      ['ui:worktreeHistoryNavigate', 'back'],
      ['ui:historySwipe', { direction: 'forward', progress: 1, browserPageId: 'p1' }],
      ['ui:historySwipe', null],
      ['ui:browserHistoryNavigate', { browserPageId: 'p1', direction: 'forward' }]
    ])
  })

  it('ignores child frames, malformed payloads, scroller-owned and suppressed gestures', () => {
    const f = fixture()
    f.input('gestureScrollBegin')
    f.wheel({}, true)
    f.wheel({ deltaX: Number.NaN })
    f.wheel({ blocked: 'no' })
    f.wheel({ blocked: true })
    f.wheel()
    f.input('gestureScrollEnd')
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    f.suppress()
    lift()
    expect(f.sent.at(-1)).toEqual(['ui:historySwipe', null])
    f.input('gestureScrollBegin')
    f.wheel()
    f.input('gestureScrollEnd')
    expect(f.navigations()).toEqual([])
  })

  it('respects the system preference, disarms on blur and disposal, and is macOS only', () => {
    enabled.mockReturnValue(false)
    const f = fixture()
    f.input('gestureScrollBegin')
    f.wheel()
    enabled.mockReturnValue(true)
    f.input('gestureScrollBegin')
    f.emitter.emit('blur')
    f.wheel()
    f.cleanup()
    expect(f.emitter.eventNames()).toEqual([])
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    expect(fixture().emitter.eventNames()).toEqual([])
    expect(f.navigations()).toEqual([])
  })

  it('cancels cleanly when a browser guest is destroyed mid-swipe without throwing or falling through', () => {
    const f = fixture({ canGoBack: true })
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    f.destroyGuest()
    expect(() => f.wheel({ deltaX: -20 })).not.toThrow()
    expect(() => lift()).not.toThrow()
    expect(f.sent.at(-1)).toEqual(['ui:historySwipe', null])
    expect(f.navigations()).toEqual([])

    const f2 = fixture({ canGoBack: true })
    f2.input('gestureScrollBegin')
    f2.wheel({ deltaX: -130 })
    f2.destroyGuest()
    f2.destroyContents()
    expect(f2.sent.at(-1)).toEqual(['ui:historySwipe', null])
    expect(f2.navigations()).toEqual([])
    f.cleanup()
    f2.cleanup()
  })

  it('cancels without navigating on native scroll cancel and main-frame navigation', () => {
    const f = fixture()
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    lift('cancel')
    expect(f.sent.at(-1)).toEqual(['ui:historySwipe', null])
    expect(f.navigations()).toEqual([])

    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    // Same-document and subframe navigations keep the swipe alive.
    f.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    f.emitter.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    f.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    lift('lift')
    expect(f.sent.at(-1)).toEqual(['ui:historySwipe', null])
    expect(f.navigations()).toEqual([])
    f.cleanup()
  })

  it('does not lock scrolling when navigation in that direction is unavailable', () => {
    const f = fixture(undefined, { canNavigate: (direction) => direction === 'back' })
    f.input('gestureScrollBegin')
    f.wheel({ deltaX: 130 })
    expect(f.lockedIds).toEqual([])
    expect(f.sent).toEqual([])
    lift('lift')
    expect(f.navigations()).toEqual([])

    f.input('gestureScrollBegin')
    f.wheel({ deltaX: -130 })
    expect(f.lockedIds).toHaveLength(1)
    lift('lift')
    expect(f.navigations()).toEqual([['ui:worktreeHistoryNavigate', 'back']])
    f.cleanup()
  })
})
