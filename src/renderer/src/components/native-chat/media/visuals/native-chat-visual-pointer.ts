// Electron emits `zoom-changed` for every Ctrl+wheel, even one the page cancelled, and main forwards it
// as an app zoom command tagged `wheel`. Over a chat visual that gesture belongs to the visual, so the
// app drops it. Pointer enter/leave on the frame's host element cannot be forged by the visual's scripts.
let hoveredVisuals = 0

/** Marks the pointer as over a chat visual; returns the matching leave callback. */
export function enterNativeChatVisual(): () => void {
  hoveredVisuals += 1
  let left = false
  return () => {
    if (!left) {
      left = true
      hoveredVisuals -= 1
    }
  }
}

export function isPointerOverNativeChatVisual(): boolean {
  return hoveredVisuals > 0
}
