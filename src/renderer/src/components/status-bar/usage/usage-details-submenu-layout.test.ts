import { describe, expect, it } from 'vitest'
import {
  computeUsageDetailsSubmenuLayout,
  USAGE_DETAILS_EDGE_PADDING,
  USAGE_DETAILS_MIN_WIDTH,
  USAGE_DETAILS_MIN_WIDTH_WITH_RAIL
} from './usage-details-submenu-layout'

describe('computeUsageDetailsSubmenuLayout', () => {
  const parentTrigger = { left: 14, right: 454 }

  it('opens beside the parent with zero overlap on a wide window and caps maxWidth to remaining viewport', () => {
    const layout = computeUsageDetailsSubmenuLayout(parentTrigger, 1180)
    expect(layout.sideOffset).toBe(0)
    expect(layout.maxWidth).toBe(1180 - USAGE_DETAILS_EDGE_PADDING - parentTrigger.right)
    expect(parentTrigger.right + layout.sideOffset + layout.maxWidth).toBeLessThanOrEqual(
      1180 - USAGE_DETAILS_EDGE_PADDING
    )
  })

  it.each([800, 700, 560, 420])(
    'shifts onto the parent and never clips the viewport at %d px width',
    (viewportWidth) => {
      const trigger = { left: 14, right: Math.min(454, viewportWidth - 8) }
      const layout = computeUsageDetailsSubmenuLayout(trigger, viewportWidth)
      const usable = viewportWidth - 2 * USAGE_DETAILS_EDGE_PADDING
      const targetWidth = Math.min(USAGE_DETAILS_MIN_WIDTH, usable)
      const spaceRight = Math.max(0, viewportWidth - USAGE_DETAILS_EDGE_PADDING - trigger.right)
      const spaceLeft = Math.max(0, trigger.left - USAGE_DETAILS_EDGE_PADDING)
      const flipsLeft = spaceRight < targetWidth && spaceLeft > spaceRight
      const left = flipsLeft
        ? trigger.left - layout.sideOffset - layout.maxWidth
        : trigger.right + layout.sideOffset
      const right = left + layout.maxWidth

      expect(layout.sideOffset).toBeLessThan(0)
      expect(left).toBeGreaterThanOrEqual(USAGE_DETAILS_EDGE_PADDING)
      expect(right).toBeLessThanOrEqual(viewportWidth - USAGE_DETAILS_EDGE_PADDING)
      expect(layout.maxWidth).toBe(targetWidth)
    }
  )

  it('flips to the left side when the parent sits on the right half of the viewport', () => {
    const rightTrigger = { left: 740, right: 1180 }
    const layout = computeUsageDetailsSubmenuLayout(rightTrigger, 1200)
    expect(layout.sideOffset).toBe(0)
    expect(layout.maxWidth).toBe(740 - USAGE_DETAILS_EDGE_PADDING)
  })

  it('shifts right over a right-anchored parent when neither side can fit 520 px', () => {
    const rightTrigger = { left: 346, right: 786 }
    const layout = computeUsageDetailsSubmenuLayout(rightTrigger, 800)
    const rightEdge = rightTrigger.left - layout.sideOffset
    const leftEdge = rightEdge - layout.maxWidth
    expect(layout.sideOffset).toBeLessThan(0)
    expect(leftEdge).toBeGreaterThanOrEqual(USAGE_DETAILS_EDGE_PADDING)
    expect(rightEdge).toBeLessThanOrEqual(800 - USAGE_DETAILS_EDGE_PADDING)
    expect(layout.maxWidth).toBe(USAGE_DETAILS_MIN_WIDTH)
  })

  it('accommodates the 52 px side rail width without clipping on narrow windows', () => {
    const layout = computeUsageDetailsSubmenuLayout(
      parentTrigger,
      560,
      USAGE_DETAILS_MIN_WIDTH_WITH_RAIL
    )
    const left = parentTrigger.right + layout.sideOffset
    const right = left + layout.maxWidth
    expect(left).toBeGreaterThanOrEqual(USAGE_DETAILS_EDGE_PADDING)
    expect(right).toBeLessThanOrEqual(560 - USAGE_DETAILS_EDGE_PADDING)
    expect(layout.maxWidth).toBe(USAGE_DETAILS_MIN_WIDTH_WITH_RAIL)
  })
})
