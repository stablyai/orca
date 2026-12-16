import { describe, expect, it } from 'vitest'
import {
  nativeTitleBarOptions,
  titleBarOverlayOptions,
  usesNativeTitleBarOverlay
} from './window-title-bar-overlay'

describe('nativeTitleBarOptions', () => {
  it('keeps inset traffic lights on macOS', () => {
    expect(nativeTitleBarOptions('darwin', false, false)).toEqual({ titleBarStyle: 'hiddenInset' })
    expect(usesNativeTitleBarOverlay('darwin', false)).toBe(false)
  })

  it('uses a themed Window Controls Overlay on Windows for Snap Layouts', () => {
    expect(nativeTitleBarOptions('win32', true, false)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#2a2a2a', symbolColor: '#f0f0f0', height: 35 }
    })
    expect(usesNativeTitleBarOverlay('win32', false)).toBe(true)
  })

  it('uses the overlay on Linux so buttons follow the system button layout', () => {
    expect(nativeTitleBarOptions('linux', false, false)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#f5f5f5', symbolColor: '#0a0a0a', height: 35 }
    })
    expect(usesNativeTitleBarOverlay('linux', false)).toBe(true)
  })

  it('keeps Linux tiling mode frameless with renderer-drawn controls', () => {
    expect(nativeTitleBarOptions('linux', false, true)).toEqual({ frame: false })
    expect(usesNativeTitleBarOverlay('linux', true)).toBe(false)
  })
})

describe('titleBarOverlayOptions', () => {
  it('clears the 1 CSS px bottom hairline across zoom levels and uses built-in frame defaults', () => {
    expect(titleBarOverlayOptions(false, 1.2)).toEqual({
      color: '#f5f5f5',
      symbolColor: '#0a0a0a',
      height: 42
    })
    expect(titleBarOverlayOptions(true, 1)).toEqual({
      color: '#2a2a2a',
      symbolColor: '#f0f0f0',
      height: 35
    })
    // Zoom levels 2, 4, 5, -3 and tiny zoom: floor(35 * zoom) stays above the scaled 1 CSS px hairline.
    expect(titleBarOverlayOptions(true, 1.2 ** 2).height).toBe(50)
    expect(titleBarOverlayOptions(true, 1.2 ** 4).height).toBe(72)
    expect(titleBarOverlayOptions(true, 1.2 ** 5).height).toBe(87)
    expect(titleBarOverlayOptions(true, 1.2 ** -3).height).toBe(20)
    expect(titleBarOverlayOptions(true, 0.01).height).toBe(1)
  })

  it('uses validated custom painted hex colors when provided', () => {
    expect(titleBarOverlayOptions(false, 1, { color: '#302040', symbolColor: '#f5f0ff' })).toEqual({
      color: '#302040',
      symbolColor: '#f5f0ff',
      height: 35
    })
    expect(
      titleBarOverlayOptions(true, 1, { color: '#302040cc', symbolColor: '#fafafaee' })
    ).toEqual({
      color: '#302040cc',
      symbolColor: '#fafafaee',
      height: 35
    })
  })

  it('falls back to built-in frame defaults when custom colors are missing or invalid', () => {
    expect(
      titleBarOverlayOptions(true, 1, {
        color: 'rgb(48, 32, 64)',
        symbolColor: '#fff'
      })
    ).toEqual({
      color: '#2a2a2a',
      symbolColor: '#f0f0f0',
      height: 35
    })
    expect(
      titleBarOverlayOptions(false, 1, {
        color: '#302040',
        symbolColor: 'not-a-color'
      })
    ).toEqual({
      color: '#302040',
      symbolColor: '#0a0a0a',
      height: 35
    })
  })
})
