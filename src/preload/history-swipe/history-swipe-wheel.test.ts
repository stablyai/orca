// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  type HistorySwipeWheel
} from '../../shared/history-swipe/history-swipe-gesture'
import { installHistorySwipeWheel } from './history-swipe-wheel'

describe('history swipe wheel reporting', () => {
  let receive: (payload: unknown) => void = () => {}
  let lock: (payload: unknown) => void = () => {}
  let reports: HistorySwipeWheel[] = []

  beforeAll(() => {
    installHistorySwipeWheel({
      on: (channel, listener) => {
        if (channel === HISTORY_SWIPE_GESTURE_CHANNEL) {
          receive = listener
        }
        if (channel === HISTORY_SWIPE_LOCK_CHANNEL) {
          lock = listener
        }
      },
      send: (_channel, wheel) => reports.push(wheel)
    })
  })

  beforeEach(() => {
    document.documentElement.style.cssText = ''
    document.body.innerHTML = '<div id="scroller"><div id="content"></div></div>'
    reports = []
    receive(7)
  })

  async function wheel(init: WheelEventInit = {}, trusted = true): Promise<void> {
    const event = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaX: -120,
      ...init
    })
    Object.defineProperty(event, 'isTrusted', { value: trusted })
    for (const key of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) {
      Object.defineProperty(event, key, { value: init[key] ?? false })
    }
    document.getElementById('content')!.dispatchEvent(event)
    await new Promise((resolve) => setTimeout(resolve))
  }

  function scroller(scrollLeft: number): void {
    const el = document.getElementById('scroller')!
    el.style.overflowX = 'auto'
    Object.defineProperties(el, {
      scrollWidth: { value: 1000, configurable: true },
      clientWidth: { value: 200, configurable: true },
      scrollLeft: { value: scrollLeft, configurable: true }
    })
  }

  it('reports trusted samples only while main tracks a gesture', async () => {
    await wheel({}, false)
    await wheel()
    receive(null)
    await wheel()
    expect(reports).toEqual([{ gestureId: 7, deltaX: -120, deltaY: 0, blocked: false }])
  })

  it('blocks only when a scroller can still move in the swipe direction, not on overscroll-behavior alone', async () => {
    document.body.style.overscrollBehaviorX = 'none'
    scroller(0)
    await wheel({ deltaX: -120 })
    await wheel({ deltaX: 120 })
    scroller(800)
    await wheel({ deltaX: 120 })
    expect(reports.map((report) => report.blocked)).toEqual([false, true, false])
  })

  it('uses RTL scroll bounds, where scrollLeft starts at 0 on the right edge', async () => {
    document.getElementById('scroller')!.style.direction = 'rtl'
    scroller(0)
    await wheel({ deltaX: -120 })
    await wheel({ deltaX: 120 })
    scroller(-800)
    await wheel({ deltaX: -120 })
    expect(reports.map((report) => report.blocked)).toEqual([true, false, false])
  })

  it('does not block forward swipes when document.scrollingElement has overflow-x: hidden or clip', async () => {
    const root = document.scrollingElement
    if (!(root instanceof HTMLElement)) {
      throw new Error('Expected document.scrollingElement to be an HTMLElement')
    }
    Object.defineProperties(root, {
      scrollWidth: { value: 1400, configurable: true },
      clientWidth: { value: 800, configurable: true },
      scrollLeft: { value: 0, configurable: true }
    })
    root.style.overflowX = 'hidden'
    await wheel({ deltaX: 120 })
    root.style.overflowX = 'clip'
    await wheel({ deltaX: 120 })
    root.style.overflowX = 'visible'
    await wheel({ deltaX: 120 })
    expect(reports.map((report) => report.blocked)).toEqual([false, false, true])
  })

  it.each([{ ctrlKey: true }, { shiftKey: true }, { deltaMode: 1 }])(
    'blocks modified or non-pixel scrolling %j',
    async (init) => {
      await wheel(init)
      expect(reports[0]?.blocked).toBe(true)
    }
  )

  it('honors cancellation by a later listener', async () => {
    const cancel = (event: Event): void => event.preventDefault()
    window.addEventListener('wheel', cancel)
    await wheel()
    window.removeEventListener('wheel', cancel)
    expect(reports[0]?.blocked).toBe(true)
  })

  it('freezes vertical scrollers with classic-scrollbar compensation, skips style walks while locked, and restores on settle or blur', async () => {
    const el = document.getElementById('scroller')!
    el.style.setProperty('overflow-y', 'auto')
    el.style.setProperty('padding-right', '8px')
    Object.defineProperties(el, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 200, configurable: true },
      offsetWidth: { value: 215, configurable: true },
      clientWidth: { value: 200, configurable: true }
    })
    const pageWheels: number[] = []
    const onPageWheel = (event: WheelEvent): void => void pageWheels.push(event.deltaY)
    el.addEventListener('wheel', onPageWheel)
    await wheel({ deltaX: -20, deltaY: 1 })
    lock(6)
    expect(el.style.getPropertyValue('overflow-y')).toBe('auto')
    lock(7)
    expect(el.style.getPropertyValue('overflow-y')).toBe('hidden')
    expect(el.style.getPropertyPriority('overflow-y')).toBe('important')
    expect(el.style.getPropertyValue('padding-right')).toBe('23px')
    expect(el.style.getPropertyPriority('padding-right')).toBe('important')

    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    await wheel({ deltaX: -5, deltaY: 40 })
    expect(styleSpy).not.toHaveBeenCalled()
    styleSpy.mockRestore()
    expect(pageWheels).toEqual([1])
    expect(reports).toHaveLength(2)

    window.dispatchEvent(new Event('blur'))
    expect(el.style.getPropertyValue('overflow-y')).toBe('auto')
    expect(el.style.getPropertyPriority('overflow-y')).toBe('')
    expect(el.style.getPropertyValue('padding-right')).toBe('8px')
    expect(el.style.getPropertyPriority('padding-right')).toBe('')

    receive(null)
    el.removeEventListener('wheel', onPageWheel)
  })
})
