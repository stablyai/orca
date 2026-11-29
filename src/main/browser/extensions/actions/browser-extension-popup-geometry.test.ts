import { describe, expect, it } from 'vitest'
import { placeBrowserExtensionPopup } from './browser-extension-popup-geometry'

const workArea = { x: 0, y: 25, width: 1440, height: 875 }
const windowBounds = { x: 100, y: 100, width: 1000, height: 700 }
// A 24px button whose anchor runs down to the toolbar's bottom edge at y=150.
const anchor = { x: 900, y: 117, width: 24, height: 33 }
const size = { width: 300, height: 200 }

describe('placeBrowserExtensionPopup', () => {
  it('opens 4px below the toolbar edge, right edge on the button', () => {
    expect(
      placeBrowserExtensionPopup({ anchor, size, workArea, windowBounds, zoomFactor: 1 })
    ).toEqual({ x: 624, y: 154, width: 300, height: 200 })
  })

  it('keeps an 8px inset from the window edge the button sits near', () => {
    const nearRight = { ...anchor, x: 1090 }
    const left = { ...anchor, x: 110 }
    const place = (a: typeof anchor) =>
      placeBrowserExtensionPopup({ anchor: a, size, workArea, windowBounds, zoomFactor: 1 })
    expect(place(nearRight).x + size.width).toBe(windowBounds.x + windowBounds.width - 8)
    expect(place(left).x).toBe(windowBounds.x + 8)
  })

  it('scales the gap and inset with Orca zoom', () => {
    const nearRight = { ...anchor, x: 1090 }
    const placed = placeBrowserExtensionPopup({
      anchor: nearRight,
      size,
      workArea,
      windowBounds,
      zoomFactor: 1.5
    })
    expect(placed.y).toBe(anchor.y + anchor.height + 6)
    expect(placed.x + size.width).toBe(windowBounds.x + windowBounds.width - 12)
  })

  it('falls back to the screen when the window is narrower than the popup', () => {
    const narrow = { x: 600, y: 100, width: 280, height: 700 }
    const placed = placeBrowserExtensionPopup({
      anchor: { ...anchor, x: 850 },
      size,
      workArea,
      windowBounds: narrow,
      zoomFactor: 1
    })
    expect(placed.x).toBe(574)
  })

  it('stays inside the screen when the window runs past it', () => {
    const offscreen = { x: 900, y: 100, width: 1000, height: 700 }
    const placed = placeBrowserExtensionPopup({
      anchor: { ...anchor, x: 1430 },
      size,
      workArea,
      windowBounds: offscreen,
      zoomFactor: 1
    })
    expect(placed.x + size.width).toBe(workArea.width)
  })

  it('flips above the button when there is no room below', () => {
    const low = { ...anchor, y: 800 }
    const placed = placeBrowserExtensionPopup({
      anchor: low,
      size,
      workArea,
      windowBounds,
      zoomFactor: 1
    })
    expect(placed.y).toBe(800 - 4 - size.height)
  })
})
