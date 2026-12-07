import { describe, expect, it, vi } from 'vitest'
import { createBrowserPointerController } from './browser-pointer-controller'
import type { BrowserFrameGeometry, BrowserPoint, BrowserZoomState } from './browser-touch-geometry'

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
  const clicks: Array<{ point: BrowserPoint; button: 'left' | 'right' }> = []
  const longPresses: BrowserPoint[] = []
  const wheels: Array<{ point: BrowserPoint; dx: number; dy: number; gestureId: number }> = []
  const controller = createBrowserPointerController({
    getGeometry: () => GEOMETRY,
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
    setCovered: (next: boolean) => {
      covered = next
    }
  }
}

describe('createBrowserPointerController', () => {
  it('distinguishes taps, slow mouse clicks, and drags with release flush', () => {
    const h = makeHarness()

    // Touch tap within slop clicks left.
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
      { point: { x: 100, y: 170 }, dx: 0, dy: -30, gestureId: 3 },
      { point: { x: 100, y: 160 }, dx: 0, dy: -10, gestureId: 3 }
    ])
  })

  it('pans zoomed frames until an edge and forwards overflow to wheel scroll', () => {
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
  })

  it('locks two-finger gestures into scroll or pinch without leaking across modes', () => {
    const h = makeHarness()

    // Parallel two-finger drag locks to scroll even if fingers drift apart while reversing.
    h.controller.pointerDown({
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      x: 100,
      y: 200,
      now: 0
    })
    h.controller.pointerDown({
      pointerId: 2,
      pointerType: 'touch',
      button: 0,
      isPrimary: false,
      x: 200,
      y: 200,
      now: 5
    })
    h.controller.pointerMove({ pointerId: 1, x: 100, y: 160, now: 30 })
    h.controller.pointerMove({ pointerId: 2, x: 200, y: 160, now: 35 })
    h.controller.pointerMove({ pointerId: 1, x: 80, y: 200, now: 65 })
    h.controller.pointerMove({ pointerId: 2, x: 220, y: 200, now: 70 })
    h.controller.pointerUp({ pointerId: 2, x: 220, y: 200, now: 80 })
    h.controller.pointerUp({ pointerId: 1, x: 80, y: 200, now: 85 })

    expect(h.getZoom().scale).toBe(1)
    expect(h.wheels.length).toBeGreaterThan(0)
    h.wheels.length = 0

    // Asymmetric pinch out then back to 1x never pre-scrolls or leaks into scroll on finger lift.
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
    h.controller.pointerUp({ pointerId: 3, x: 105, y: 205, now: 240 })

    expect(h.wheels).toEqual([])
    expect(h.clicks).toEqual([])
  })

  it('recovers from orphaned pointers and suppresses post-long-press drift and covered touches', () => {
    vi.useFakeTimers()
    try {
      const h = makeHarness()

      // Long-press fires right-click and suppresses subsequent finger drift before release.
      h.controller.pointerDown({
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 100,
        now: 0
      })
      vi.advanceTimersByTime(560)
      h.controller.pointerMove({ pointerId: 1, x: 100, y: 180, now: 600 })
      h.controller.pointerUp({ pointerId: 1, x: 100, y: 180, now: 620 })
      expect(h.longPresses).toEqual([{ x: 100, y: 100 }])
      expect(h.wheels).toEqual([])
      expect(h.clicks).toEqual([])

      // Dialog covers page mid-touch and its pointerup is dropped; a fresh primary touch recovers cleanly.
      h.controller.pointerDown({
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        x: 100,
        y: 100,
        now: 700
      })
      h.setCovered(true)
      h.controller.cancel({ suppressUntilRelease: true })
      h.controller.pointerMove({ pointerId: 2, x: 100, y: 200, now: 740 })
      expect(h.wheels).toEqual([])

      h.setCovered(false)
      expect(
        h.controller.pointerDown({
          pointerId: 3,
          pointerType: 'touch',
          button: 0,
          isPrimary: true,
          x: 120,
          y: 120,
          now: 800
        })
      ).toBe(true)
      h.controller.pointerUp({ pointerId: 3, x: 120, y: 120, now: 840 })
      expect(h.clicks).toEqual([{ point: { x: 120, y: 120 }, button: 'left' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards native wheel bursts without -0 and ignores ctrl-pinch', () => {
    const h = makeHarness()

    h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 80, ctrlKey: false, now: 1000 })
    h.controller.wheel({ x: 150, y: 120, deltaX: 0, deltaY: 50, ctrlKey: true, now: 1040 })
    h.controller.wheel({ x: 150, y: 120, deltaX: 10, deltaY: 0, ctrlKey: false, now: 1500 })

    expect(Object.is(h.wheels[0]?.dx, 0)).toBe(true)
    expect(h.wheels).toEqual([
      { point: { x: 150, y: 120 }, dx: 0, dy: -80, gestureId: 1 },
      { point: { x: 150, y: 120 }, dx: -10, dy: 0, gestureId: 2 }
    ])
  })
})
