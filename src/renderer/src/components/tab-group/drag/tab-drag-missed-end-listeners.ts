import { createEmbedderWindowFocusGuard } from '../../tab-bar/strip/tab-strip-pointer-gesture'

/** Recover missed Electron/dnd-kit drag endings so stale drag state cannot consume later clicks; return cleanup. */
export function installTabDragMissedEndListeners(onMissedEnd: () => void): () => void {
  let cleanupTimer: number | null = null
  const focusGuard = createEmbedderWindowFocusGuard()

  const clearIfDndMissedEnd = (): void => {
    if (cleanupTimer !== null) {
      window.clearTimeout(cleanupTimer)
    }
    cleanupTimer = window.setTimeout(() => {
      cleanupTimer = null
      onMissedEnd()
    }, 0)
  }

  const onWindowBlur = (event: FocusEvent): void => {
    if (focusGuard.onWindowBlur(event)) {
      return
    }
    clearIfDndMissedEnd()
  }

  const onWindowFocus = (event: FocusEvent): void => {
    if (focusGuard.onWindowFocus(event)) {
      return
    }
    clearIfDndMissedEnd()
  }

  window.addEventListener('pointerup', clearIfDndMissedEnd)
  window.addEventListener('pointercancel', clearIfDndMissedEnd)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)

  return () => {
    if (cleanupTimer !== null) {
      window.clearTimeout(cleanupTimer)
    }
    window.removeEventListener('pointerup', clearIfDndMissedEnd)
    window.removeEventListener('pointercancel', clearIfDndMissedEnd)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
  }
}
