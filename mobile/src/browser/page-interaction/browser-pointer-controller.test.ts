import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrowserPointerController } from './browser-pointer-controller'
import {
  accumulateBrowserWheelDelta,
  mapScreenToBrowserPoint,
  panBrowserZoomWithOverflow,
  type BrowserFrameGeometry,
  type BrowserPoint,
  type BrowserZoomState
} from './browser-touch-geometry'

const GEOMETRY: BrowserFrameGeometry = {
  sourceWidth: 1200,
  sourceHeight: 800,
  viewportWidth: 600,
  viewportHeight: 400,
  renderedWidth: 600,
  renderedHeight: 400,
  offsetX: 0,
  offsetY: 0,
  scale: 0.5,
  pageScale: 1
}

function makeHarness(initialZoom: BrowserZoomState = { scale: 1, offsetX: 0, offsetY: 0 }) {
  let zoom = { ...initialZoom }
  let covered = false
  let geometry = GEOMETRY
  const clicks: { point: BrowserPoint; button: 'left' | 'right' }[] = []
  const longPresses: BrowserPoint[] = []
  const wheels: { point: BrowserPoint; dx: number; dy: number; gestureId: number }[] = []
  const controller = createBrowserPointerController({
    getGeometry: () => geometry,
    getZoom: () => zoom,
    isPageCovered: () => covered,
    onZoom: (next) => {
      zoom = next
    },
    onClick: (point, button) => clicks.push({ point, button }),
    onLongPress: (point) => longPresses.push(point),
    onWheel: (point, dx, dy, gestureId) => wheels.push({ point, dx, dy, gestureId })
  })
  return {
    controller,
    clicks,
    longPresses,
    wheels,
    getZoom: () => zoom,
    setGeometry: (next: BrowserFrameGeometry) => {
      geometry = next
    },
    setCovered: (next: boolean) => {
      covered = next
    }
  }
}

const finger = {
  pointerId: 1,
  pointerType: 'touch',
  isPrimary: true,
  button: 0,
  x: 100,
  y: 200,
  now: 0
}

describe('createBrowserPointerController', () => {
  it('includes the release sample without turning a tap or cancelled drag into a scroll', () => {
    const { controller, clicks, wheels } = makeHarness()
    controller.pointerDown(finger)
    controller.pointerUp({ ...finger, y: 185, now: 20 })
    controller.pointerDown(finger)
    controller.pointerUp({ ...finger, y: 150, now: 20 })
    controller.pointerDown(finger)
    controller.pointerMove({ ...finger, y: 180, now: 25 })
    controller.pointerMove({ ...finger, y: 165, now: 30 })
    controller.pointerCancel(1)
    expect(clicks).toEqual([{ point: { x: 100, y: 185 }, button: 'left' }])
    expect(wheels.map((w) => w.dy)).toEqual([-50, -20])
  })

  it('pans first and sends only overflow on a zoomed lift', () => {
    const h = makeHarness({ scale: 2, offsetX: 0, offsetY: -150 })
    h.controller.pointerDown(finger)
    h.controller.pointerMove({ ...finger, y: 170, now: 25 })
    h.controller.pointerUp({ ...finger, y: 125, now: 30 })
    expect(h.getZoom().offsetY).toBe(-200)
    expect(h.wheels.map((w) => w.dy)).toEqual([-25])
  })

  it('latches the first in-frame point after a margin and reanchors after resize', () => {
    const h = makeHarness()
    h.setGeometry({ ...GEOMETRY, offsetY: 100, renderedHeight: 200 })
    h.controller.pointerDown({ ...finger, y: 20 })
    h.controller.pointerMove({ ...finger, y: 60, now: 30 })
    h.controller.pointerMove({ ...finger, y: 120, now: 60 })
    h.controller.pointerMove({ ...finger, y: 160, now: 90 })
    h.setGeometry(GEOMETRY)
    h.controller.pointerMove({ ...finger, y: 190, now: 120 })
    h.controller.pointerUp({ ...finger, y: 210, now: 130 })
    expect(h.wheels.map((w) => w.point.y)).toEqual([60, 120, 120, 190, 190])
  })

  it('leaves a two-finger midpoint behind and anchors at the remaining finger', () => {
    const { controller, wheels } = makeHarness()
    controller.pointerDown(finger)
    const other = { ...finger, pointerId: 2, isPrimary: false, x: 200 }
    controller.pointerDown(other)
    controller.pointerMove({ ...finger, y: 170, now: 30 })
    controller.pointerMove({ ...other, y: 170, now: 35 })
    controller.pointerUp({ ...other, y: 170, now: 40 })
    controller.pointerMove({ ...finger, y: 140, now: 70 })
    controller.pointerUp({ ...finger, y: 110, now: 80 })
    expect(wheels.map((w) => w.point)).toEqual([
      { x: 150, y: 170 },
      { x: 100, y: 170 },
      { x: 100, y: 170 }
    ])
  })

  it('ignores a distant lift after an undecided two-finger gesture', () => {
    const { controller, wheels } = makeHarness()
    controller.pointerDown(finger)
    controller.pointerDown({ ...finger, pointerId: 2, isPrimary: false, x: 200 })
    controller.pointerUp({ ...finger, pointerId: 2, x: 200, now: 30 })
    controller.pointerUp({ ...finger, y: 100, now: 60 })
    expect(wheels).toEqual([])
  })

  it('distinguishes taps, slow mouse clicks, and drags with release flush', () => {
    const h = makeHarness()

    expect(
      h.controller.pointerDown({
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 200,
        now: 0
      })
    ).toBe(true)
    h.controller.pointerMove({ pointerId: 1, x: 104, y: 203, now: 20 })
    h.controller.pointerUp({ pointerId: 1, x: 104, y: 203, now: 80 })

    // Slow mouse click (>550ms) still fires left click because long-press is touch-only.
    h.controller.pointerDown({
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      isPrimary: true,
      x: 120,
      y: 200,
      now: 100
    })
    h.controller.pointerUp({ pointerId: 2, x: 120, y: 200, now: 900 })
    expect(h.clicks).toEqual([
      { point: { x: 104, y: 203 }, button: 'left' },
      { point: { x: 120, y: 200 }, button: 'left' }
    ])

    // Touch drag emits wheel deltas and flushes trailing movement on release.
    h.controller.pointerDown({
      pointerId: 3,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      x: 100,
      y: 200,
      now: 1000
    })
    h.controller.pointerMove({ pointerId: 3, x: 100, y: 170, now: 1030 })
    h.controller.pointerMove({ pointerId: 3, x: 100, y: 160, now: 1040 })
    h.controller.pointerUp({ pointerId: 3, x: 100, y: 160, now: 1045 })
    expect(h.wheels).toEqual([
      { point: { x: 100, y: 200 }, dx: 0, dy: -30, gestureId: 3 },
      { point: { x: 100, y: 200 }, dx: 0, dy: -10, gestureId: 3 }
    ])
  })

  it('pans zoomed frames until an edge and forwards only post-clamp overflow to wheel', () => {
    // At 2x zoom on a 600x400 frame, maxOffsetY is (400*2 - 400)/2 = 200.
    const h = makeHarness({ scale: 2, offsetX: 0, offsetY: -180 })

    h.controller.pointerDown({
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      x: 200,
      y: 200,
      now: 0
    })
    h.controller.pointerMove({ pointerId: 1, x: 200, y: 150, now: 30 })
    h.controller.pointerUp({ pointerId: 1, x: 200, y: 150, now: 40 })

    expect(h.getZoom()).toEqual({ scale: 2, offsetX: 0, offsetY: -200 })
    expect(h.wheels).toEqual([{ point: { x: 200, y: 150 }, dx: 0, dy: -30, gestureId: 1 }])

    // Out-of-bounds offset from a resize clamps without leaking a bogus vertical overflow on horizontal drag.
    const pan = panBrowserZoomWithOverflow(
      { scale: 2, offsetX: 0, offsetY: -250 },
      20,
      0,
      GEOMETRY,
      1,
      3.5
    )
    expect(pan).toEqual({
      nextZoom: { scale: 2, offsetX: 20, offsetY: -200 },
      changed: true,
      overflowX: 0,
      overflowY: 0
    })

    // Letterboxed drag keeps a valid clamped wheel anchor strictly inside exclusive CDP bounds while strict clicks reject off-frame points.
    const letterboxedMeta = { deviceWidth: 600, deviceHeight: 100, pageScaleFactor: 1 }
    const layout = { width: 600, height: 400 }
    const zoom = { scale: 2, offsetX: 0, offsetY: 0 }
    expect(mapScreenToBrowserPoint(300, 60, layout, letterboxedMeta, zoom)).toBeNull()
    expect(
      mapScreenToBrowserPoint(300, 60, layout, letterboxedMeta, zoom, { clampToFrame: true })
    ).toEqual({ x: 300, y: 0 })
    expect(
      mapScreenToBrowserPoint(950, 380, layout, letterboxedMeta, zoom, { clampToFrame: true })
    ).toEqual({ x: 599, y: 99 })
  })

  it('locks two-finger gestures cleanly even when fingers align along the drag axis', () => {
    const h = makeHarness()

    // Vertically aligned fingers pause >80ms before moving down: lower finger arrives first by 20px, must still scroll not pinch.
    h.controller.pointerDown({
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      x: 100,
      y: 100,
      now: 0
    })
    h.controller.pointerDown({
      pointerId: 2,
      pointerType: 'touch',
      button: 0,
      isPrimary: false,
      x: 100,
      y: 200,
      now: 5
    })
    h.controller.pointerMove({ pointerId: 2, x: 100, y: 220, now: 120 })
    h.controller.pointerMove({ pointerId: 1, x: 100, y: 120, now: 125 })
    h.controller.pointerMove({ pointerId: 2, x: 100, y: 250, now: 155 })
    h.controller.pointerMove({ pointerId: 1, x: 100, y: 150, now: 160 })
    h.controller.pointerUp({ pointerId: 2, x: 100, y: 250, now: 170 })
    h.controller.pointerUp({ pointerId: 1, x: 100, y: 150, now: 175 })

    expect(h.getZoom().scale).toBe(1)
    expect(h.wheels.reduce((sum, w) => sum + w.dy, 0)).toBe(50)
    h.wheels.length = 0

    // One-finger-anchored pinch out then back to 1x zooms without pre-scrolling or leaking on lift.
    h.controller.pointerDown({
      pointerId: 3,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      x: 100,
      y: 200,
      now: 100
    })
    h.controller.pointerDown({
      pointerId: 4,
      pointerType: 'touch',
      button: 0,
      isPrimary: false,
      x: 200,
      y: 200,
      now: 105
    })
    h.controller.pointerMove({ pointerId: 4, x: 212, y: 200, now: 130 })
    h.controller.pointerMove({ pointerId: 4, x: 300, y: 200, now: 160 })
    expect(h.getZoom().scale).toBe(2)
    h.controller.pointerMove({ pointerId: 4, x: 200, y: 200, now: 190 })
    expect(h.getZoom().scale).toBe(1)
    h.controller.pointerUp({ pointerId: 4, x: 200, y: 200, now: 200 })
    h.controller.pointerMove({ pointerId: 3, x: 105, y: 205, now: 230 })
    h.controller.pointerUp({ pointerId: 3, x: 105, y: 250, now: 240 })

    expect(h.wheels).toEqual([])
    expect(h.clicks).toEqual([])
  })

  it('recovers stale same-type pointers, ignores cross-type primary presses, and suppresses covered/long-press drift', () => {
    vi.useFakeTimers()
    try {
      const h = makeHarness()

      // Primary mouse press during an active touch does not cancel or interrupt the touch scroll.
      h.controller.pointerDown({
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 200,
        now: 0
      })
      expect(
        h.controller.pointerDown({
          pointerId: 99,
          pointerType: 'mouse',
          button: 0,
          isPrimary: true,
          x: 50,
          y: 50,
          now: 10
        })
      ).toBe(false)
      h.controller.pointerMove({ pointerId: 1, x: 100, y: 160, now: 30 })
      h.controller.pointerUp({ pointerId: 1, x: 100, y: 160, now: 40 })
      expect(h.wheels).toEqual([{ point: { x: 100, y: 200 }, dx: 0, dy: -40, gestureId: 1 }])
      h.wheels.length = 0

      // Long-press right-click suppresses subsequent finger drift before release.
      h.controller.pointerDown({
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 100,
        now: 100
      })
      vi.advanceTimersByTime(560)
      h.controller.pointerMove({ pointerId: 2, x: 100, y: 180, now: 700 })
      h.controller.pointerUp({ pointerId: 2, x: 100, y: 180, now: 720 })
      expect(h.longPresses).toEqual([{ x: 100, y: 100 }])
      expect(h.wheels).toEqual([])

      // Dialog covers page mid-touch and its pointerup is dropped; a fresh primary mouse press recovers cleanly too.
      h.controller.pointerDown({
        pointerId: 3,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 100,
        now: 800
      })
      h.setCovered(true)
      h.controller.cancel({ suppressUntilRelease: true })
      h.controller.pointerMove({ pointerId: 3, x: 100, y: 200, now: 840 })
      expect(h.wheels).toEqual([])

      h.setCovered(false)
      expect(
        h.controller.pointerDown({
          pointerId: 4,
          pointerType: 'mouse',
          button: 0,
          isPrimary: true,
          x: 120,
          y: 120,
          now: 900
        })
      ).toBe(true)
      h.controller.pointerUp({ pointerId: 4, x: 120, y: 120, now: 940 })
      expect(h.clicks).toEqual([{ point: { x: 120, y: 120 }, button: 'left' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('batches native wheel bursts without -0, ignores ctrl-pinch, and carries sub-pixel remainders', () => {
    vi.useFakeTimers()
    try {
      const h = makeHarness()

      // Leading tick flushes immediately; rapid 120Hz follow-ups batch into one trailing flush.
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 20, ctrlKey: false, now: 1000 })
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 15, ctrlKey: false, now: 1008 })
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 25, ctrlKey: false, now: 1016 })
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 50, ctrlKey: true, now: 1020 })
      expect(h.wheels).toHaveLength(1)
      vi.advanceTimersByTime(30)
      h.controller.wheel({ x: 150, y: 120, deltaX: 10, deltaY: 0, ctrlKey: false, now: 1500 })

      expect(Object.is(h.wheels[0]?.dx, 0)).toBe(true)
      expect(h.wheels).toEqual([
        { point: { x: 150, y: 120 }, dx: 0, dy: -20, gestureId: 1 },
        { point: { x: 150, y: 120 }, dx: 0, dy: -40, gestureId: 1 },
        { point: { x: 150, y: 120 }, dx: -10, dy: 0, gestureId: 2 }
      ])

      // A left press during a pending 24ms native-wheel batch flushes the buffered delta before starting the click; cancel still discards it.
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 12, ctrlKey: false, now: 1508 })
      h.controller.pointerDown({
        pointerId: 10,
        pointerType: 'mouse',
        button: 0,
        isPrimary: true,
        x: 160,
        y: 130,
        now: 1510
      })
      h.controller.pointerUp({ pointerId: 10, x: 160, y: 130, now: 1520 })
      expect(h.wheels[3]).toEqual({ point: { x: 150, y: 120 }, dx: 0, dy: -12, gestureId: 2 })
      expect(h.clicks).toEqual([{ point: { x: 160, y: 130 }, button: 'left' }])

      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 8, ctrlKey: false, now: 1530 })
      h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 16, ctrlKey: false, now: 1538 })
      h.controller.cancel()
      vi.advanceTimersByTime(30)
      expect(h.wheels).toHaveLength(5)
      expect(h.wheels[4]).toEqual({ point: { x: 150, y: 120 }, dx: 0, dy: -8, gestureId: 4 })

      // Four 0.25-pixel trackpad wheel ticks at 1x accumulate to 1 whole CSS pixel instead of rounding to 0.
      let remainder = { dx: 0, dy: 0 }
      let emitted = 0
      for (let i = 0; i < 4; i += 1) {
        const step = accumulateBrowserWheelDelta(0, -0.25, remainder, null, 1)
        emitted += step.delta.dy
        remainder = step.remainder
      }
      expect(emitted).toBe(1)
      expect(remainder.dy).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('touch fling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // 160px up in 64ms: 2.5 px/ms at lift.
  function flick(h: ReturnType<typeof makeHarness>, pointerId = 1) {
    const f = { ...finger, pointerId, y: 300 }
    h.controller.pointerDown(f)
    for (const [y, now] of [
      [260, 16],
      [220, 32],
      [180, 48]
    ] as const) {
      h.controller.pointerMove({ ...f, y, now })
    }
    h.controller.pointerUp({ ...f, y: 140, now: 64 })
    return h.wheels.length
  }
  const sumDy = (wheels: { dy: number }[]) => wheels.reduce((sum, w) => sum + w.dy, 0)

  it('glides past the finger on the same gesture and anchor, and survives lostpointercapture', () => {
    const h = makeHarness()
    const dragged = flick(h)
    expect(sumDy(h.wheels)).toBe(-160)
    h.controller.pointerCancel(1)
    vi.advanceTimersByTime(3000)
    const glide = h.wheels.slice(dragged)
    expect(glide.length).toBeGreaterThan(10)
    expect(new Set(h.wheels.map((w) => w.gestureId)).size).toBe(1)
    expect(glide.every((w) => w.point.x === 100 && w.point.y === 300)).toBe(true)
    // 2.5 px/ms decays to the 0.12 px/ms stop over a 500ms time constant.
    expect(sumDy(glide)).toBeCloseTo(-500 * (2.5 - 0.12), 6)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not glide after a slow drag or a rest before lift', () => {
    const h = makeHarness()
    h.controller.pointerDown({ ...finger, y: 300 })
    h.controller.pointerMove({ ...finger, y: 270, now: 300 })
    h.controller.pointerUp({ ...finger, y: 240, now: 600 })
    h.controller.pointerDown({ ...finger, y: 300, now: 1000 })
    h.controller.pointerMove({ ...finger, y: 280, now: 1016 })
    h.controller.pointerMove({ ...finger, y: 260, now: 1032 })
    h.controller.pointerMove({ ...finger, y: 240, now: 1048 })
    h.controller.pointerMove({ ...finger, y: 240, now: 1070 })
    h.controller.pointerUp({ ...finger, y: 240, now: 1098 })
    const lifted = h.wheels.length
    expect(sumDy(h.wheels)).toBe(-120)
    vi.advanceTimersByTime(3000)
    expect(h.wheels.length).toBe(lifted)
  })

  it('stops on a catching touch without a tap or long press, and a catch can drag on', () => {
    const h = makeHarness()
    flick(h)
    vi.advanceTimersByTime(100)
    h.controller.pointerDown({ ...finger, now: 1000 })
    const caught = h.wheels.length
    vi.advanceTimersByTime(1000)
    h.controller.pointerUp({ ...finger, now: 2000 })
    expect(h.wheels.length).toBe(caught)
    expect(h.clicks).toEqual([])
    expect(h.longPresses).toEqual([])

    flick(h)
    vi.advanceTimersByTime(100)
    h.controller.pointerDown({ ...finger, now: 3000 })
    const before = h.wheels.length
    h.controller.pointerMove({ ...finger, y: 140, now: 3400 })
    h.controller.pointerUp({ ...finger, y: 140, now: 3500 })
    expect(sumDy(h.wheels.slice(before))).toBe(-60)
    expect(h.clicks).toEqual([])
  })

  it('stops for cancel, native wheel, and mouse or pen presses, keeping their clicks', () => {
    const h = makeHarness()
    const stop = [
      () => h.controller.cancel(),
      () => h.controller.wheel({ x: 50, y: 50, deltaX: 0, deltaY: 10, ctrlKey: false, now: 5000 }),
      () => {
        h.controller.pointerDown({ ...finger, pointerType: 'mouse', pointerId: 7, now: 5000 })
        h.controller.pointerUp({ ...finger, pointerId: 7, now: 5010 })
      },
      () => {
        h.controller.pointerDown({ ...finger, pointerType: 'pen', pointerId: 8, now: 6000 })
        h.controller.pointerUp({ ...finger, pointerId: 8, now: 6010 })
      }
    ]
    for (const run of stop) {
      flick(h)
      vi.advanceTimersByTime(100)
      run()
      vi.advanceTimersByTime(100)
      const stopped = h.wheels.length
      vi.advanceTimersByTime(3000)
      expect(h.wheels.length).toBe(stopped)
    }
    expect(h.clicks.map((c) => c.button)).toEqual(['left', 'left'])
  })

  it('does not glide after a zoomed pan or a two-finger scroll', () => {
    const zoomed = makeHarness({ scale: 2, offsetX: 0, offsetY: 0 })
    flick(zoomed)
    const panned = zoomed.wheels.length
    vi.advanceTimersByTime(3000)
    expect(zoomed.wheels.length).toBe(panned)

    const h = makeHarness()
    const other = { ...finger, pointerId: 2, isPrimary: false, x: 200, y: 300 }
    h.controller.pointerDown({ ...finger, y: 300 })
    h.controller.pointerDown(other)
    for (const [y, now] of [
      [260, 16],
      [220, 32],
      [180, 48]
    ] as const) {
      h.controller.pointerMove({ ...finger, y, now })
      h.controller.pointerMove({ ...other, y, now })
    }
    h.controller.pointerUp({ ...other, y: 180, now: 56 })
    h.controller.pointerUp({ ...finger, y: 180, now: 64 })
    const scrolled = h.wheels.length
    expect(scrolled).toBeGreaterThan(0)
    vi.advanceTimersByTime(3000)
    expect(h.wheels.length).toBe(scrolled)
  })
})
