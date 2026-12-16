import { describe, expect, it } from 'vitest'
import {
  resolveInitialWindowControlsOverlayState,
  resolveWindowControlsOverlayState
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

  it('drops insets while fullscreen even when Windows Electron keeps overlay.visible true', () => {
    const previous = { active: true, leading: 0, trailing: 138 }
    expect(resolveWindowControlsOverlayState(overlay(true, 0, 862), 1000, previous, true)).toEqual({
      active: true,
      leading: 0,
      trailing: 0
    })
    // Leaving fullscreen restores the live overlay inset.
    expect(
      resolveWindowControlsOverlayState(
        overlay(true, 0, 862),
        1000,
        { active: true, leading: 0, trailing: 0 },
        false
      )
    ).toEqual({
      active: true,
      leading: 0,
      trailing: 138
    })
  })

  it('stays inactive in fullscreen for frameless windows without an overlay', () => {
    expect(resolveWindowControlsOverlayState(overlay(false, 0, 0), 1000, INACTIVE, true)).toEqual(
      INACTIVE
    )
  })
})

describe('resolveInitialWindowControlsOverlayState', () => {
  it('keeps controls suppressed when a native-overlay window mounts or reloads in fullscreen', () => {
    expect(resolveInitialWindowControlsOverlayState(overlay(false, 0, 0), 1000, true)).toEqual({
      active: true,
      leading: 0,
      trailing: 0
    })
    expect(
      resolveInitialWindowControlsOverlayState(overlay(true, 0, 862), 1000, true, true)
    ).toEqual({
      active: true,
      leading: 0,
      trailing: 0
    })
  })

  it('stays inactive for frameless windows without a native overlay or without the overlay API', () => {
    expect(resolveInitialWindowControlsOverlayState(overlay(false, 0, 0), 1000, false)).toEqual(
      INACTIVE
    )
    expect(
      resolveInitialWindowControlsOverlayState(overlay(false, 0, 0), 1000, false, true)
    ).toEqual(INACTIVE)
    expect(resolveInitialWindowControlsOverlayState(undefined, 1000, true)).toEqual(INACTIVE)
  })
})
