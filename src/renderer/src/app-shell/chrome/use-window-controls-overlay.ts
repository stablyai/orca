import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

// Chromium's Window Controls Overlay API; not yet in TypeScript's DOM lib.
type WindowControlsOverlayLike = Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
  visible: boolean
  getTitlebarAreaRect: () => { x: number; width: number }
}

export type WindowControlsOverlayState = {
  /** The window was created with a native overlay, so the renderer must not draw its own controls. */
  active: boolean
  /** CSS px the native buttons occupy before (left of) the titlebar area. */
  leading: number
  /** CSS px the native buttons occupy after (right of) the titlebar area. */
  trailing: number
}

const INACTIVE: WindowControlsOverlayState = { active: false, leading: 0, trailing: 0 }
const ACTIVE_HIDDEN: WindowControlsOverlayState = { active: true, leading: 0, trailing: 0 }

export function resolveWindowControlsOverlayState(
  overlay: WindowControlsOverlayLike | undefined,
  viewportWidth: number,
  previous: WindowControlsOverlayState
): WindowControlsOverlayState {
  if (!overlay?.visible) {
    // Linux fullscreen hides the overlay; keep it active so frameless fallback controls do not appear.
    return previous.active ? ACTIVE_HIDDEN : INACTIVE
  }
  const rect = overlay.getTitlebarAreaRect()
  return {
    active: true,
    leading: Math.max(0, Math.round(rect.x)),
    trailing: Math.max(0, Math.round(viewportWidth - rect.x - rect.width))
  }
}

export function resolveInitialWindowControlsOverlayState(
  overlay: WindowControlsOverlayLike | undefined,
  viewportWidth: number,
  hasNativeTitleBarOverlay: boolean
): WindowControlsOverlayState {
  // Linux fullscreen hides a native overlay on first mount/reload before geometrychange fires.
  const seed = overlay && hasNativeTitleBarOverlay ? ACTIVE_HIDDEN : INACTIVE
  return resolveWindowControlsOverlayState(overlay, viewportWidth, seed)
}

/** Windows keeps the overlay visible in fullscreen but paints no caption buttons, so reserve no space for them. */
export function withFullScreenInsets(
  state: WindowControlsOverlayState,
  isFullScreen: boolean
): WindowControlsOverlayState {
  return isFullScreen && state.active ? ACTIVE_HIDDEN : state
}

function isWindowControlsOverlay(value: unknown): value is WindowControlsOverlayLike {
  return typeof value === 'object' && value !== null && 'getTitlebarAreaRect' in value
}

function readOverlay(): WindowControlsOverlayLike | undefined {
  const overlay: unknown = Reflect.get(navigator, 'windowControlsOverlay')
  return isWindowControlsOverlay(overlay) ? overlay : undefined
}

function sameState(a: WindowControlsOverlayState, b: WindowControlsOverlayState): boolean {
  return a.active === b.active && a.leading === b.leading && a.trailing === b.trailing
}

/** Track where the native window buttons sit; the desktop's button layout decides the side on Linux. */
export function useWindowControlsOverlay(): WindowControlsOverlayState {
  const isFullScreen = useAppStoreKey('isFullScreen')
  const [state, setState] = useState(() =>
    resolveInitialWindowControlsOverlayState(
      readOverlay(),
      window.innerWidth,
      window.api?.ui?.hasNativeTitleBarOverlay === true
    )
  )
  useEffect(() => {
    const overlay = readOverlay()
    if (!overlay) {
      return
    }
    const update = (): void => {
      setState((previous) => {
        const next = resolveWindowControlsOverlayState(overlay, window.innerWidth, previous)
        return sameState(previous, next) ? previous : next
      })
    }
    // Zoom changes CSS px without a geometry event, but it does resize the viewport.
    overlay.addEventListener('geometrychange', update)
    window.addEventListener('resize', update)
    update()
    return () => {
      overlay.removeEventListener('geometrychange', update)
      window.removeEventListener('resize', update)
    }
  }, [])
  return withFullScreenInsets(state, isFullScreen)
}
