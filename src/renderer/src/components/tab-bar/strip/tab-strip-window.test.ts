// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { TAB_PILL_MIN_WIDTH_PX } from './tab-width-rules'
import {
  TAB_STRIP_WINDOW_MIN_TABS,
  TAB_STRIP_WINDOW_SLOT_PX,
  computeTabStripGapWidthPx,
  computeTabStripRange,
  revealFirstUnmountedTabStripSlot
} from './tab-strip-window'

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    top: 0,
    bottom: 32,
    width,
    height: 32,
    x: left,
    y: 0,
    toJSON: () => ({})
  }
}

describe('tab-strip-window stride and reveal math', () => {
  it('uses the compact pill minimum width as the windowed slot width', () => {
    expect(TAB_STRIP_WINDOW_SLOT_PX).toBe(TAB_PILL_MIN_WIDTH_PX)
    // 3 unmounted slots = 3 * 88 + 2 * 6 = 276px.
    expect(computeTabStripGapWidthPx(3)).toBe(276)
    expect(computeTabStripGapWidthPx(1)).toBe(88)
    expect(computeTabStripGapWidthPx(0)).toBe(0)
  })

  it('computes the mounted window range using the compact stride', () => {
    const stride = TAB_PILL_MIN_WIDTH_PX + TAB_STRIP_GAP_PX
    expect(computeTabStripRange(TAB_STRIP_WINDOW_MIN_TABS - 1, 0, 500)).toBeNull()

    // Scroll to index 40 in a 500px viewport (perView = ceil(500 / 94) = 6).
    const scrollLeft = TAB_STRIP_INSET_PX + 40 * stride
    const range = computeTabStripRange(120, scrollLeft, 500)
    expect(range).toEqual({ start: 32, end: 64 })
  })

  it('scrolls an unmounted newly opened slot into view using gap geometry', () => {
    const stride = TAB_PILL_MIN_WIDTH_PX + TAB_STRIP_GAP_PX
    const count = TAB_STRIP_WINDOW_MIN_TABS
    const slotIds = Array.from({ length: count }, (_, index) => `tab-${index}`)
    const strip = document.createElement('div')
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 400 })
    strip.scrollLeft = 0
    strip.getBoundingClientRect = () => rect(0, 400)

    // Gap represents unmounted indices [20, 100), placed right after 20 mounted slots.
    const gap = document.createElement('div')
    gap.dataset.tabStripGap = ''
    gap.dataset.tabStripGapStart = '20'
    gap.dataset.tabStripGapEnd = String(count)
    const gapLeft = TAB_STRIP_INSET_PX + 20 * stride
    gap.getBoundingClientRect = () =>
      rect(gapLeft - strip.scrollLeft, computeTabStripGapWidthPx(80))
    strip.appendChild(gap)
    document.body.appendChild(strip)

    const revealed = revealFirstUnmountedTabStripSlot(strip, slotIds, ['tab-50'])
    expect(revealed).toBe(true)
    const targetRight = TAB_STRIP_INSET_PX + 50 * stride + TAB_PILL_MIN_WIDTH_PX
    expect(strip.scrollLeft).toBe(targetRight + TAB_STRIP_INSET_PX - 400)

    strip.remove()
  })
})
