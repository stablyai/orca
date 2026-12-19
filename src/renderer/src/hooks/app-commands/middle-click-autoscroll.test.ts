import { describe, expect, it } from 'vitest'
import { getMiddleClickAutoscrollScrollPosition } from './middle-click-autoscroll-model'

const base = {
  anchorX: 100,
  anchorY: 100,
  pointerX: 100,
  pointerY: 100,
  scrollLeft: 0,
  scrollTop: 0,
  maxScrollLeft: 400,
  maxScrollTop: 800,
  elapsedMs: 32
}

describe('middle-click autoscroll velocity', () => {
  it('does not scroll inside the dead zone and scrolls just past it', () => {
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 108 })).toBeNull()
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 92 })).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 109, elapsedMs: 16 })
    ).toEqual({ scrollLeft: 0, scrollTop: 10 * 0.016 })
  })

  it('scales speed with distance past the dead zone', () => {
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 158 })).toEqual({
      scrollLeft: 0,
      scrollTop: (58 - 8) * 10 * 0.032
    })
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208 })).toEqual({
      scrollLeft: 0,
      scrollTop: (108 - 8) * 10 * 0.032
    })
  })

  it('caps both frame time and speed', () => {
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208, elapsedMs: 1000 })
    ).toEqual(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 208, elapsedMs: 32 }))
    // 10000px past the anchor would be 99920px/s uncapped; the cap holds it to 3200px/s.
    expect(getMiddleClickAutoscrollScrollPosition({ ...base, pointerY: 10100 })).toEqual({
      scrollLeft: 0,
      scrollTop: 3200 * 0.032
    })
  })

  it('moves both axes independently and clamps at the scroll edges', () => {
    expect(
      getMiddleClickAutoscrollScrollPosition({
        ...base,
        scrollLeft: 100,
        scrollTop: 790,
        pointerX: 0,
        pointerY: 500
      })
    ).toEqual({ scrollLeft: 100 - 92 * 10 * 0.032, scrollTop: 800 })
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, scrollTop: 800, pointerY: 500 })
    ).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 0, elapsedMs: 0 })
    ).toBeNull()
  })
})
