import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HISTORY_SWIPE_AVAILABILITY_CHANNEL,
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  HISTORY_SWIPE_WHEEL_CHANNEL
} from '../../../../shared/history-swipe/history-swipe-gesture'
import type { MacTrackpadPhase } from './macos-trackpad-lift'

const { enabled } = vi.hoisted(() => ({ enabled: vi.fn(() => true) }))
vi.mock('electron', () => ({
  systemPreferences: { isSwipeTrackingFromScrollEventsEnabled: enabled }
}))
let phaseAvailable = true
const phaseListeners = new Set<(phase: MacTrackpadPhase) => void>()
vi.mock('./macos-trackpad-lift', () => ({
  onMacTrackpadPhase: (listener: (phase: MacTrackpadPhase) => void) => {
    if (!phaseAvailable) {
      return null
    }
    phaseListeners.add(listener)
    return () => phaseListeners.delete(listener)
  }
}))
import {
  canHistorySwipeNavigate,
  routeHistorySwipe,
  trackAppHistorySwipeAvailability,
  trackHistorySwipe
} from './history-swipe-tracking'

const emitPhase = (phase: MacTrackpadPhase): void =>
  phaseListeners.forEach((listener) => listener(phase))

function fixture(options?: {
  allowAppSurfaceTargets?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  withPage?: boolean
}) {
  const emitter = new EventEmitter()
  const rendererEmitter = new EventEmitter()
  const frame = {}
  let activeId: number | null = null
  let gestureSends = 0
  let contentsDestroyed = false
  let guestDestroyed = false
  let suppressed = false
  const sent: unknown[][] = []
  const lockedIds: number[] = []
  const contents = Object.assign(emitter, {
    get mainFrame() {
      if (contentsDestroyed) {
        throw new Error('Object has been destroyed')
      }
      return frame
    },
    isDestroyed: () => contentsDestroyed,
    send: (channel: string, id: number | null) => {
      if (channel === HISTORY_SWIPE_GESTURE_CHANNEL) {
        activeId = id
        gestureSends += 1
      } else if (channel === HISTORY_SWIPE_LOCK_CHANNEL && typeof id === 'number') {
        lockedIds.push(id)
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements every WebContents member used.
  const rendererWc = Object.assign(rendererEmitter, {
    mainFrame: frame,
    isDestroyed: () => false,
    send: (...args: unknown[]) => sent.push(args)
  }) as unknown as Electron.WebContents
  const guest = {
    isDestroyed: () => guestDestroyed,
    get navigationHistory() {
      if (guestDestroyed) {
        throw new Error('Object has been destroyed')
      }
      return {
        canGoBack: () => options?.canGoBack ?? true,
        canGoForward: () => options?.canGoForward ?? true
      }
    }
  }
  const page =
    options?.withPage === false
      ? undefined
      : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements every WebContents member used.
        { guest: guest as unknown as Electron.WebContents, browserPageId: 'p1' }
  const cleanupAvailability = trackAppHistorySwipeAvailability(rendererWc)
  const cleanupSwipe = trackHistorySwipe({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements every WebContents member used.
    contents: contents as unknown as Electron.WebContents,
    isSuppressed: () => suppressed,
    allowAppSurfaceTargets: options?.allowAppSurfaceTargets,
    canNavigate: (direction) => canHistorySwipeNavigate(rendererWc, direction, page),
    onUpdate: (update) => routeHistorySwipe(rendererWc, update, page)
  })
  return {
    emitter,
    sent,
    lockedIds,
    activeId: () => activeId,
    gestureSends: () => gestureSends,
    navigations: () => sent.filter(([channel]) => channel !== 'ui:historySwipe'),
    cleanup: () => {
      cleanupSwipe()
      cleanupAvailability()
    },
    setAppAvailability: (availability: { back: boolean; forward: boolean }) =>
      rendererEmitter.emit(
        'ipc-message',
        { senderFrame: frame },
        HISTORY_SWIPE_AVAILABILITY_CHANNEL,
        availability
      ),
    suppress: () => void (suppressed = true),
    unsuppress: () => void (suppressed = false),
    destroyAll: () => {
      guestDestroyed = true
      contentsDestroyed = true
      emitter.emit('destroyed')
    },
    input: (type: string) => emitter.emit('input-event', {}, { type }),
    beginTrackpadGesture: () => {
      emitPhase('begin')
      emitter.emit('input-event', {}, { type: 'gestureScrollBegin' })
    },
    wheel: (overrides: Record<string, unknown> = {}, fromChildFrame = false) =>
      emitter.emit(
        'ipc-message',
        { senderFrame: fromChildFrame ? {} : frame },
        HISTORY_SWIPE_WHEEL_CHANNEL,
        { gestureId: activeId, deltaX: -120, deltaY: 0, blocked: false, ...overrides }
      )
  }
}

describe('history swipe tracking', () => {
  afterEach(() => {
    phaseListeners.clear()
    vi.unstubAllGlobals()
  })
  beforeEach(() => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    enabled.mockReturnValue(true)
    phaseAvailable = true
  })

  it('arms only after a native trackpad begin and stays off when the native monitor is unavailable', () => {
    const f = fixture()
    const scrollWithoutTouch = (): void => {
      f.input('gestureScrollBegin')
      f.wheel({ deltaX: -150 })
      f.input('gestureScrollEnd')
    }
    scrollWithoutTouch()
    emitPhase('begin')
    emitPhase('lift')
    scrollWithoutTouch()
    emitPhase('begin')
    emitPhase('cancel')
    scrollWithoutTouch()
    emitPhase('begin')
    f.emitter.emit('blur')
    scrollWithoutTouch()
    expect(f.gestureSends()).toBe(0)
    expect(f.navigations()).toEqual([])
    f.cleanup()

    phaseAvailable = false
    const unavailable = fixture()
    unavailable.beginTrackpadGesture()
    expect(unavailable.activeId()).toBeNull()
    unavailable.cleanup()
  })

  it('arms a scroll whose native touch begin arrives after the scroll begin', () => {
    const f = fixture()
    f.input('gestureScrollBegin')
    f.input('gestureScrollEnd')
    emitPhase('begin')
    expect(f.gestureSends()).toBe(0)
    emitPhase('lift')

    f.input('gestureScrollBegin')
    emitPhase('begin')
    f.wheel({ deltaX: -150 })
    expect(f.lockedIds).toHaveLength(1)
    emitPhase('lift')
    expect(f.navigations()).toEqual([
      ['ui:browserHistoryNavigate', { browserPageId: 'p1', direction: 'back' }]
    ])

    // A mouse-wheel scroll still open when a touch begins must not use up that touch's begin.
    f.input('gestureScrollBegin')
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -150 })
    expect(f.lockedIds).toHaveLength(2)
    emitPhase('lift')
    f.cleanup()
  })

  it('never arms a pending scroll that began suppressed, was lifted, or belongs to another surface', () => {
    const f = fixture()
    f.suppress()
    f.input('gestureScrollBegin')
    f.unsuppress()
    emitPhase('begin')
    expect(f.gestureSends()).toBe(0)
    emitPhase('lift')

    f.input('gestureScrollBegin')
    emitPhase('lift')
    emitPhase('begin')
    expect(f.gestureSends()).toBe(0)
    emitPhase('lift')

    const other = fixture()
    f.input('gestureScrollBegin')
    emitPhase('begin')
    expect(f.gestureSends()).toBe(1)
    expect(other.gestureSends()).toBe(0)
    emitPhase('lift')
    other.cleanup()
    f.cleanup()
  })

  it('commits on native lift, cancels on native cancel, and falls through from page to app history', () => {
    const f = fixture({ canGoBack: false, canGoForward: true })
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -130 })
    expect(f.navigations()).toEqual([])
    emitPhase('lift')
    f.wheel({ deltaX: -200 })
    f.input('gestureScrollEnd')
    expect(f.navigations()).toEqual([['ui:worktreeHistoryNavigate', 'back']])

    f.sent.length = 0
    f.beginTrackpadGesture()
    f.wheel({ deltaX: 130 })
    emitPhase('lift')
    expect(f.navigations()).toEqual([
      ['ui:browserHistoryNavigate', { browserPageId: 'p1', direction: 'forward' }]
    ])

    f.sent.length = 0
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -130 })
    emitPhase('cancel')
    expect(f.navigations()).toEqual([])
    f.cleanup()
  })

  it('gates scroll lock on app availability and cancels on blur or cross-document navigation', () => {
    const f = fixture({ withPage: false })
    f.setAppAvailability({ back: true, forward: false })
    f.beginTrackpadGesture()
    f.wheel({ deltaX: 130 })
    expect(f.lockedIds).toEqual([])
    expect(f.navigations()).toEqual([])
    emitPhase('lift')

    f.beginTrackpadGesture()
    f.wheel({ deltaX: -130 })
    expect(f.lockedIds).toHaveLength(1)
    f.emitter.emit('blur')
    f.input('gestureScrollEnd')
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -130 })
    f.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    f.emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    emitPhase('lift')
    expect(f.navigations()).toEqual([])
    f.cleanup()
  })

  it('enforces frame, suppression, destroyed WebContents, and darwin-only boundaries', () => {
    const f = fixture()
    f.beginTrackpadGesture()
    f.wheel({}, true)
    f.wheel({ blocked: true })
    f.wheel()
    f.input('gestureScrollEnd')
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -130 })
    f.suppress()
    emitPhase('lift')
    expect(f.navigations()).toEqual([])

    const f2 = fixture()
    f2.beginTrackpadGesture()
    f2.wheel({ deltaX: -130 })
    f2.destroyAll()
    expect(() => f2.wheel({ deltaX: -20 })).not.toThrow()
    expect(() => emitPhase('lift')).not.toThrow()
    expect(f2.navigations()).toEqual([])

    f.cleanup()
    f.beginTrackpadGesture()
    expect(f.activeId()).toBeNull()
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    const nonDarwin = fixture()
    nonDarwin.beginTrackpadGesture()
    expect(nonDarwin.activeId()).toBeNull()
    nonDarwin.cleanup()
  })

  it('routes app-window swipes over streamed remote pages and open bot items even when workspace history is empty', () => {
    const f = fixture({ withPage: false, allowAppSurfaceTargets: true })
    f.setAppAvailability({ back: false, forward: false })

    // Streamed remote browser page locks on the initial landing target and steps remote page history.
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -80, remotePageId: 'remote-tab-9' })
    f.wheel({ deltaX: -60, remotePageId: 'other-tab' })
    expect(f.lockedIds).toHaveLength(1)
    expect(f.sent[0]).toEqual([
      'ui:historySwipe',
      { direction: 'back', progress: 80 / 120, browserPageId: 'remote-tab-9' }
    ])
    emitPhase('lift')
    expect(f.navigations()).toEqual([
      ['ui:browserHistoryNavigate', { browserPageId: 'remote-tab-9', direction: 'back' }]
    ])

    // Open BotItemPane handles back swipes, while forward swipes still respect workspace forward availability.
    f.sent.length = 0
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -140, botItemPaneId: 'item-pane-3' })
    expect(f.sent[0]).toEqual([
      'ui:historySwipe',
      {
        direction: 'back',
        progress: 140 / 120,
        browserPageId: null,
        botItemPaneId: 'item-pane-3'
      }
    ])
    emitPhase('lift')
    expect(f.navigations()).toEqual([['ui:botItemHistoryBack', 'item-pane-3']])

    f.sent.length = 0
    const locksBeforeForward = f.lockedIds.length
    f.beginTrackpadGesture()
    f.wheel({ deltaX: 140, botItemPaneId: 'item-pane-3' })
    expect(f.lockedIds).toHaveLength(locksBeforeForward)
    emitPhase('lift')
    expect(f.navigations()).toEqual([])
    f.cleanup()
  })

  it('ignores spoofed app surface target ids from untrusted guest WebContents', () => {
    const f = fixture({ canGoBack: false, allowAppSurfaceTargets: false })
    f.setAppAvailability({ back: true, forward: false })
    f.beginTrackpadGesture()
    f.wheel({ deltaX: -140, remotePageId: 'spoofed-tab', botItemPaneId: 'spoofed-item' })
    emitPhase('lift')
    expect(f.navigations()).toEqual([['ui:worktreeHistoryNavigate', 'back']])
    f.cleanup()
  })
})
