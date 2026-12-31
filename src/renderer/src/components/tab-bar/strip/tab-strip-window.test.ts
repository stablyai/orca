import { describe, expect, it } from 'vitest'
import {
  TAB_STRIP_WINDOW_MIN_TABS,
  computeTabStripGapWidthPx,
  computeTabStripRange,
  computeUnmountedTabStripRevealScrollLeft
} from './tab-strip-window'
import { TAB_PILL_MIN_WIDTH_PX, TAB_PINNED_ICON_ONLY_WIDTH_PX } from './tab-width-rules'

function makeMixedWidths(compactCount: number, regularCount: number): number[] {
  return [
    ...Array.from({ length: compactCount }, () => TAB_PINNED_ICON_ONLY_WIDTH_PX),
    ...Array.from({ length: regularCount }, () => TAB_PILL_MIN_WIDTH_PX)
  ]
}

describe('tab-strip-window variable slot widths', () => {
  it('stays unwindowed at 99 tabs and windows at 100 tabs', () => {
    const widths99 = makeMixedWidths(99, 0)
    const widths100 = makeMixedWidths(100, 0)
    expect(computeTabStripRange(TAB_STRIP_WINDOW_MIN_TABS - 1, 500, 1000, widths99)).toBeNull()
    expect(computeTabStripRange(TAB_STRIP_WINDOW_MIN_TABS, 500, 1000, widths100)).toEqual({
      start: 0,
      end: 80
    })
  })

  it('computes exact gap widths for compact, mixed, and uniform runs', () => {
    const mixed = makeMixedWidths(24, 86)
    // 16 compact pins: 16 * 30 + 15 * 6 = 570
    expect(computeTabStripGapWidthPx(16, mixed, 0)).toBe(570)
    // 24 compact + 8 regular: 24 * 30 + 8 * 88 + 31 * 6 = 1610
    expect(computeTabStripGapWidthPx(32, mixed, 0)).toBe(1610)
    // Regular tail starting at index 32: 16 * 88 + 15 * 6 = 1498
    expect(computeTabStripGapWidthPx(16, mixed, 32)).toBe(1498)
    // Uniform fallback when slotWidths is omitted matches regular 88px stride
    expect(computeTabStripGapWidthPx(16)).toBe(1498)
  })

  it('keeps the scrolled viewport covered with zero blank gap on 120 compact pins and mixed strips', () => {
    const compact120 = makeMixedWidths(120, 0)
    // 120 compact pins (36px stride), 1000px viewport scrolled to 500px: must cover [0, 1500]
    expect(computeTabStripRange(120, 500, 1000, compact120)).toEqual({ start: 0, end: 80 })
    // Mixed 24 compact + 86 regular, 841px viewport scrolled to 1600px: must cover [1600, 2441]
    const mixed = makeMixedWidths(24, 86)
    expect(computeTabStripRange(110, 1600, 841, mixed)).toEqual({ start: 16, end: 64 })
  })

  it('reveals a far offscreen unmounted tab using actual compact slot widths', () => {
    const widths = [...makeMixedWidths(120, 0), TAB_PILL_MIN_WIDTH_PX]
    // Tail spacer [32, 121) starts at 6 + 32 * 36 = 1158; index 120 left = 6 + 120 * 36 = 4326, right = 4414
    const targetScrollLeft = computeUnmountedTabStripRevealScrollLeft(0, 841, 120, widths, {
      start: 32,
      left: 6 + 32 * 36
    })
    expect(targetScrollLeft).toBe(3579)
    // Fallback without a covering spacer produces the same target scrollLeft
    expect(computeUnmountedTabStripRevealScrollLeft(0, 841, 120, widths)).toBe(3579)
  })
})
