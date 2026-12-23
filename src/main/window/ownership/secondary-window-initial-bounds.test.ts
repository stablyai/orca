import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  screen: {
    getDisplayMatching: () => null,
    getPrimaryDisplay: () => null
  }
}))

import { resolveInitialSecondaryWindowBounds } from './secondary-window-initial-bounds'

describe('resolveInitialSecondaryWindowBounds with dropPoint', () => {
  const minimum = { minWidth: 640, minHeight: 480 }
  const sourceBounds = { x: 100, y: 80, width: 1000, height: 700 }

  it('centers horizontally on dropPoint and offsets below the top chrome within the work area', () => {
    const bounds = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: 1000, y: 200 },
      sourceBounds,
      minimum,
      workArea: { x: 0, y: 25, width: 1920, height: 1055 }
    })

    expect(bounds).toEqual({ x: 500, y: 182, width: 1000, height: 700 })
  })

  it('clamps drop-positioned bounds to a standard display work area and shrinks oversized source bounds', () => {
    const clampedBottomRight = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: 1890, y: 1020 },
      sourceBounds,
      minimum,
      workArea: { x: 0, y: 25, width: 1920, height: 1055 }
    })
    expect(clampedBottomRight).toEqual({ x: 920, y: 380, width: 1000, height: 700 })

    const shrunk = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: 400, y: 10 },
      sourceBounds: { x: 0, y: 0, width: 1600, height: 1100 },
      minimum,
      workArea: { x: 0, y: 25, width: 1280, height: 720 }
    })
    expect(shrunk).toEqual({ x: 0, y: 25, width: 1280, height: 720 })
  })

  it('clamps drop-positioned bounds inside a negative-origin secondary display work area', () => {
    const leftDisplay = { x: -1920, y: -200, width: 1920, height: 1080 }

    const clampedTopLeft = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: -1850, y: -195 },
      sourceBounds,
      minimum,
      workArea: leftDisplay
    })
    expect(clampedTopLeft).toEqual({ x: -1920, y: -200, width: 1000, height: 700 })

    const clampedBottomRight = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: -40, y: 840 },
      sourceBounds,
      minimum,
      workArea: leftDisplay
    })
    expect(clampedBottomRight).toEqual({ x: -1000, y: 180, width: 1000, height: 700 })

    const centered = resolveInitialSecondaryWindowBounds({
      dropPoint: { x: -960, y: 100 },
      sourceBounds,
      minimum,
      workArea: leftDisplay
    })
    expect(centered).toEqual({ x: -1460, y: 82, width: 1000, height: 700 })
  })
})
