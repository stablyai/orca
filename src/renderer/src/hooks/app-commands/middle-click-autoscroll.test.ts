// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginMiddleClickAutoscroll,
  cancelMiddleClickAutoscroll,
  installMiddleClickAutoscroll
} from './middle-click-autoscroll'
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

describe('cancelling gesture', () => {
  let cleanup: (() => void) | null = null

  afterEach(() => {
    cleanup?.()
    cleanup = null
    cancelMiddleClickAutoscroll()
    document.body.innerHTML = ''
  })

  function setup() {
    const scroller = document.createElement('div')
    document.body.appendChild(scroller)
    const button = document.createElement('button')
    button.textContent = 'Jump to latest'
    document.body.appendChild(button)
    const seen: string[] = []
    for (const type of ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu'] as const) {
      button.addEventListener(type, () => {
        seen.push(type)
      })
    }
    cleanup = installMiddleClickAutoscroll(window)
    expect(beginMiddleClickAutoscroll({ scroller, clientX: 10, clientY: 10 })).toBe(true)
    return { scroller, button, seen }
  }

  const fire = (target: Element, type: string, button: number): MouseEvent => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button })
    target.dispatchEvent(event)
    return event
  }

  const indicator = (): Element | null =>
    document.querySelector('[data-middle-click-autoscroll-indicator]')

  it('consumes the cancelling press and its follow-ups for a left click', () => {
    const { button, seen } = setup()

    const down = fire(button, 'mousedown', 0)
    expect(down.defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(seen).toEqual([])

    expect(fire(button, 'mouseup', 0).defaultPrevented).toBe(true)
    expect(fire(button, 'click', 0).defaultPrevented).toBe(true)
    expect(seen).toEqual([])

    // The gesture is over, so a later click reaches its target again.
    expect(fire(button, 'click', 0).defaultPrevented).toBe(false)
    expect(seen).toEqual(['click'])
  })

  it('consumes the cancelling press and its follow-ups for a right click', () => {
    const { button, seen } = setup()

    expect(fire(button, 'mousedown', 2).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'contextmenu', 2).defaultPrevented).toBe(true)
    expect(fire(button, 'mouseup', 2).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })

  it('keeps the session armed on the initiating middle release, then consumes a cancelling middle press', () => {
    const { scroller, button, seen } = setup()

    const release = fire(scroller, 'mouseup', 1)
    expect(release.defaultPrevented).toBe(true)
    expect(indicator()).not.toBeNull()

    expect(fire(button, 'mousedown', 1).defaultPrevented).toBe(true)
    expect(indicator()).toBeNull()
    expect(fire(button, 'mouseup', 1).defaultPrevented).toBe(true)
    expect(fire(button, 'auxclick', 1).defaultPrevented).toBe(true)
    expect(seen).toEqual([])
  })
})
