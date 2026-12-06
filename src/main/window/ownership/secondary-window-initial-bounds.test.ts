import { describe, expect, it } from 'vitest'
import {
  resolveInitialSecondaryWindowBounds,
  resolveInitialSecondaryWindowChromeUI,
  SECONDARY_WINDOW_CASCADE_OFFSET_PX,
  SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH
} from './secondary-window-initial-bounds'

describe('secondary window initial bounds and chrome defaults', () => {
  it('inherits source window size with a small cascade offset and clamps to display workArea', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 }
    const cascaded = resolveInitialSecondaryWindowBounds({
      sourceBounds: { x: 100, y: 80, width: 1200, height: 760 },
      minimum: { minWidth: 480, minHeight: 360 },
      workArea
    })
    expect(cascaded).toEqual({
      x: 100 + SECONDARY_WINDOW_CASCADE_OFFSET_PX,
      y: 80 + SECONDARY_WINDOW_CASCADE_OFFSET_PX,
      width: 1200,
      height: 760
    })

    // Near the right/bottom edges or full workArea: stay completely inside workArea without shrinking unnecessarily.
    const clamped = resolveInitialSecondaryWindowBounds({
      sourceBounds: { x: 300, y: 200, width: 1280, height: 820 },
      minimum: { minWidth: 480, minHeight: 360 },
      workArea
    })
    expect(clamped).toEqual({ x: 160, y: 80, width: 1280, height: 820 })

    // Explicit restore bounds bypass source inheritance.
    const explicit = { x: 40, y: 60, width: 920, height: 680 }
    expect(
      resolveInitialSecondaryWindowBounds({
        requestedBounds: explicit,
        sourceBounds: { x: 100, y: 80, width: 1200, height: 760 },
        minimum: { minWidth: 480, minHeight: 360 },
        workArea
      })
    ).toEqual(explicit)
  })

  it('starts the right sidebar closed unless the new window opens wide and the source had it open', () => {
    expect(
      resolveInitialSecondaryWindowChromeUI(
        { sidebarOpen: true, rightSidebarOpen: true },
        SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH - 1
      )
    ).toEqual({ sidebarOpen: true, rightSidebarOpen: false })

    expect(
      resolveInitialSecondaryWindowChromeUI(
        { sidebarOpen: true, rightSidebarOpen: true },
        SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH
      )
    ).toEqual({ sidebarOpen: true, rightSidebarOpen: true })

    expect(
      resolveInitialSecondaryWindowChromeUI(
        { sidebarOpen: true, rightSidebarOpen: false },
        SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH + 200
      )
    ).toEqual({ sidebarOpen: true, rightSidebarOpen: false })
  })
})
