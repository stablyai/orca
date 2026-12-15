import { describe, expect, it } from 'vitest'
import {
  resolveInitialWindowControlsOverlayState,
  resolveWindowControlsOverlayState,
  withFullScreenInsets
} from './use-window-controls-overlay'

const INACTIVE = { active: false, leading: 0, trailing: 0 }

function overlay(visible: boolean, x: number, width: number) {
  return {
    visible,
    getTitlebarAreaRect: () => ({ x, width }),
    addEventListener: () => {},
    removeEventListener: () => {}
  }
}

describe('resolveWindowControlsOverlayState', () => {
  it('reserves the leading edge for a close-only left layout', () => {
    // GNOME button-layout 'close:' puts one button before the titlebar area.
    expect(resolveWindowControlsOverlayState(overlay(true, 40, 960), 1000, INACTIVE)).toEqual({
      active: true,
      leading: 40,
      trailing: 0
    })
  })

  it('reserves the trailing edge for a right-side layout', () => {
    // GNOME button-layout ':minimize,maximize,close'.
    expect(resolveWindowControlsOverlayState(overlay(true, 0, 880), 1000, INACTIVE)).toEqual({
      active: true,
      leading: 0,
      trailing: 120
    })
  })

  it('reserves both edges when buttons sit on both sides', () => {
    expect(resolveWindowControlsOverlayState(overlay(true, 40, 880), 1000, INACTIVE)).toEqual({
      active: true,
      leading: 40,
      trailing: 80
    })
  })

  it('falls back to renderer controls when the window has no overlay', () => {
    expect(resolveWindowControlsOverlayState(overlay(false, 0, 0), 1000, INACTIVE)).toEqual(
      INACTIVE
    )
    expect(resolveWindowControlsOverlayState(undefined, 1000, INACTIVE)).toEqual(INACTIVE)
  })

  it('stays active with no insets when fullscreen hides an existing overlay', () => {
    const previous = { active: true, leading: 40, trailing: 0 }
    expect(resolveWindowControlsOverlayState(overlay(false, 0, 0), 1000, previous)).toEqual({
      active: true,
      leading: 0,
      trailing: 0
    })
  })
})

describe('resolveInitialWindowControlsOverlayState', () => {
  it('keeps controls suppressed when a native-overlay window mounts or reloads in fullscreen', () => {
    expect(resolveInitialWindowControlsOverlayState(overlay(false, 0, 0), 1000, true)).toEqual({
      active: true,
      leading: 0,
      trailing: 0
    })
  })

  it('stays inactive for frameless windows without a native overlay or without the overlay API', () => {
    expect(resolveInitialWindowControlsOverlayState(overlay(false, 0, 0), 1000, false)).toEqual(
      INACTIVE
    )
    expect(resolveInitialWindowControlsOverlayState(undefined, 1000, true)).toEqual(INACTIVE)
  })
})

describe('withFullScreenInsets', () => {
  it('drops the caption-button inset that Windows keeps reporting in fullscreen', () => {
    // Windows fullscreen leaves overlay.visible true with the caption width still excluded.
    const windowed = resolveWindowControlsOverlayState(overlay(true, 0, 1782), 1920, INACTIVE)
    expect(windowed.trailing).toBe(138)
    expect(withFullScreenInsets(windowed, true)).toEqual({ active: true, leading: 0, trailing: 0 })
    expect(withFullScreenInsets(windowed, false)).toBe(windowed)
  })

  it('leaves windows without a native overlay unchanged in fullscreen', () => {
    expect(withFullScreenInsets(INACTIVE, true)).toBe(INACTIVE)
  })
})
