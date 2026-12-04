import { describe, expect, it } from 'vitest'
import {
  arePaneTitleOverlayRectsEqual,
  computePaneTitleOverlayRect
} from './pane-title-overlay-rects'

describe('pane-title-overlay-rects', () => {
  it.each([
    { dpr: 1, border: 1 },
    { dpr: 1.25, border: 1 / 1.25 },
    { dpr: 1.3888888, border: 1 / 1.3888888 },
    { dpr: 1.5, border: 1 / 1.5 },
    { dpr: 1.6666666, border: 1 / 1.6666666 },
    { dpr: 1.8257419, border: 1 / 1.8257419 },
    { dpr: 2, border: 1 }
  ])(
    'places the header flush inside Chromium-snapped borders at dpr=$dpr without intruding into row 0',
    ({ border }) => {
      const containerRect = { left: 280, top: 36 }
      const paneRect = { left: 284, top: 40, width: 543 }
      const headerHeight = 28

      const overlay = computePaneTitleOverlayRect(paneRect, containerRect, {
        left: border,
        right: border,
        top: border
      })

      expect(overlay.left).toBeCloseTo(4 + border, 6)
      expect(overlay.top).toBeCloseTo(4 + border, 6)
      expect(overlay.width).toBeCloseTo(543 - 2 * border, 6)

      // Even with zero vertical terminal padding, header bottom never exceeds xterm-container top.
      const headerBottom = containerRect.top + overlay.top + headerHeight
      const xtermTopWithZeroPadding = paneRect.top + border + headerHeight
      expect(headerBottom).toBeLessThanOrEqual(xtermTopWithZeroPadding + 1e-9)
    }
  )

  it('detects subpixel border shifts on fractional DPR changes instead of swallowing them', () => {
    const atIntegerDpr = { 1: { left: 5, top: 5, width: 541 } }
    const atFractionalDpr = { 1: { left: 4.5477, top: 4.5477, width: 541.9046 } }

    expect(arePaneTitleOverlayRectsEqual(atIntegerDpr, atFractionalDpr)).toBe(false)
    expect(
      arePaneTitleOverlayRectsEqual(atFractionalDpr, {
        1: { left: 4.5478, top: 4.5476, width: 541.9045 }
      })
    ).toBe(true)
  })
})
