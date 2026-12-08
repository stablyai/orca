import { describe, expect, it } from 'vitest'
import {
  nativeTitleBarOptions,
  titleBarOverlayOptions,
  usesNativeTitleBarOverlay
} from './window-title-bar-overlay'

describe('nativeTitleBarOptions', () => {
  it('keeps inset traffic lights on macOS', () => {
    expect(nativeTitleBarOptions('darwin', false)).toEqual({ titleBarStyle: 'hiddenInset' })
  })

  it('uses a themed Window Controls Overlay on Windows for Snap Layouts', () => {
    expect(nativeTitleBarOptions('win32', true)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#171717', symbolColor: '#fafafa', height: 36 }
    })
    expect(usesNativeTitleBarOverlay('win32')).toBe(true)
  })
})

describe('titleBarOverlayOptions', () => {
  it('scales the overlay height with UI zoom and follows the light theme', () => {
    expect(titleBarOverlayOptions(false, 1.2)).toEqual({
      color: '#ffffff',
      symbolColor: '#0a0a0a',
      height: 43
    })
  })
})
