// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { TAB_PILL_MIN_WIDTH_PX } from './tab-width-rules'
import {
  TAB_STRIP_WINDOW_MIN_TABS,
  TAB_STRIP_WINDOW_SLOT_PX,
  buildTabStripSegments,
  computeTabStripGapWidthPx,
  computeTabStripRange,
  readResizingTabStripSlot,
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

  it('accounts for custom tab widths and flex gaps in spacers, range, and wide-tab reveal', () => {
    const count = TAB_STRIP_WINDOW_MIN_TABS
    const slotIds = Array.from({ length: count }, (_, index) => `tab-${index}`)
    const customWidths: Record<string, number> = {
      'tab-0': 300,
      'tab-1': 200,
      'tab-2': 150,
      'tab-50': 500
    }
    // Gap [0, 3) = (300 + 200 + 150) + 2 * 6 = 662px.
    const segments = buildTabStripSegments(count, { start: 3, end: 20 }, [], slotIds, customWidths)
    expect(segments[0]).toEqual({ kind: 'gap', start: 0, end: 3, width: 662 })

    // Wide custom tab (500px > 400px viewport) clamps reveal to its left edge instead of clipping it.
    const strip = document.createElement('div')
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 400 })
    strip.scrollLeft = 0
    strip.getBoundingClientRect = () => rect(0, 400)
    document.body.appendChild(strip)

    expect(revealFirstUnmountedTabStripSlot(strip, slotIds, ['tab-50'], customWidths)).toBe(true)
    const expectedLeft =
      TAB_STRIP_INSET_PX + (300 + 200 + 150 + 47 * TAB_PILL_MIN_WIDTH_PX) + 50 * TAB_STRIP_GAP_PX
    expect(strip.scrollLeft).toBe(expectedLeft - TAB_STRIP_INSET_PX)
    strip.remove()
  })

  it('overlays a live resizing draft width when computing the mounted range', () => {
    const count = 120
    const slotIds = Array.from({ length: count }, (_, index) => `tab-${index}`)
    // Shrinking a persisted wide tab pulls following tabs into the mounted range before mouseup.
    const wideRange = computeTabStripRange(count, 2200, 600, slotIds, { 'tab-20': 640 })
    const shrunkRange = computeTabStripRange(
      count,
      2200,
      600,
      slotIds,
      { 'tab-20': 640 },
      { id: 'tab-20', width: 88 }
    )
    expect(wideRange).toEqual({ start: 16, end: 32 })
    expect(shrunkRange).toEqual({ start: 16, end: 48 })

    // Growing an unpersisted tab when tabWidthsById is empty bypasses the uniform-stride fast path.
    expect(computeTabStripRange(count, 2200, 600, slotIds, {})).toEqual({ start: 16, end: 48 })
    expect(
      computeTabStripRange(count, 2200, 600, slotIds, {}, { id: 'tab-5', width: 640 })
    ).toEqual({ start: 0, end: 32 })

    const strip = document.createElement('div')
    const slot = document.createElement('div')
    slot.dataset.tabStripSlot = 'tab-20'
    slot.dataset.tabResizing = ''
    slot.style.width = '360px'
    strip.appendChild(slot)
    expect(readResizingTabStripSlot(strip)).toEqual({ id: 'tab-20', width: 360 })

    slot.style.width = ''
    slot.getBoundingClientRect = () => rect(0, 240)
    expect(readResizingTabStripSlot(strip)).toEqual({ id: 'tab-20', width: 240 })

    delete slot.dataset.tabResizing
    expect(readResizingTabStripSlot(strip)).toBeNull()
  })
})
