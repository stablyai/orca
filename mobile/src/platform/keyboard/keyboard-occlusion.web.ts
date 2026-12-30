import { useSyncExternalStore } from 'react'
import { hostOs } from '../host-os.web'

const IOS_KEYBOARD_MOTION_MS = 250

export type ShellKeyboardSource = {
  read: () => number
  /** How long the keyboard takes to reach `read`; undefined from apps that do not say. */
  motionMs: () => number | undefined
  subscribe: (listener: (height: number) => void) => () => void
}

let shellKeyboard: ShellKeyboardSource | null = null

// Shell WebViews zero IME insets, so visualViewport does not move; use the shell’s reported height.
export function publishShellKeyboardSource(source: ShellKeyboardSource | null): void {
  shellKeyboard = source
}

// RN Web keyboard events are stubs; measure the visual viewport outside the shell, including offsetTop for scrolling.
// Reject zoom geometry because it cannot distinguish keyboard from pinch; 16px inputs avoid focus zoom while preserving accessible pinch zoom. Missing scale means 1 on older WebViews.
function occlusion(viewport: VisualViewport): number | null {
  if ((viewport.scale ?? 1) !== 1) {
    return null
  }
  return Math.max(0, window.innerHeight - (viewport.height + viewport.offsetTop))
}

function visualViewport(): VisualViewport | undefined {
  return window.visualViewport ?? undefined
}

// iOS apps report the keyboard as it starts to move; Android ones once it has stopped, unless they say how long it takes.
export function keyboardMotionMs(): number {
  return shellKeyboard === null
    ? 0
    : (shellKeyboard.motionMs() ?? (hostOs() === 'ios' ? IOS_KEYBOARD_MOTION_MS : 0))
}

export function subscribeSoftKeyboard(
  onShow: (height: number, duration: number) => void,
  onHide: (duration: number) => void
): () => void {
  let open = currentSoftKeyboardHeight() > 0
  const read = (height: number): void => {
    if (height > 0) {
      open = true
      onShow(height, keyboardMotionMs())
    } else if (open) {
      open = false
      onHide(keyboardMotionMs())
    }
  }
  if (shellKeyboard !== null) {
    return shellKeyboard.subscribe(read)
  }
  const viewport = visualViewport()
  if (viewport === undefined) {
    return () => {}
  }
  const measure = (): void => read(occlusion(viewport) ?? 0)
  viewport.addEventListener('resize', measure)
  viewport.addEventListener('scroll', measure)

  return () => {
    viewport.removeEventListener('resize', measure)
    viewport.removeEventListener('scroll', measure)
  }
}

// Seed late subscribers: an already-open keyboard sends no new show event.
export function currentSoftKeyboardHeight(): number {
  return measuredSoftKeyboardHeight() ?? 0
}

// Null when the page cannot measure the keyboard, so callers keep their keyboard-agnostic behavior instead of reading "none".
export function measuredSoftKeyboardHeight(): number | null {
  if (shellKeyboard !== null) {
    return shellKeyboard.read()
  }
  const viewport = visualViewport()
  return viewport === undefined ? null : occlusion(viewport)
}

function subscribeKeyboardHeight(onChange: () => void): () => void {
  return subscribeSoftKeyboard(onChange, onChange)
}

// Read on first render too, so a view that mounts under an open keyboard paints in place.
export function useKeyboardOcclusion(): number {
  return useSyncExternalStore(subscribeKeyboardHeight, currentSoftKeyboardHeight)
}

export function useSoftKeyboard(): { readonly height: number; readonly visible: boolean } {
  const height = useKeyboardOcclusion()
  return { height, visible: height > 0 }
}
