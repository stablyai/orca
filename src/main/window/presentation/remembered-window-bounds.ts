import { app, type BrowserWindow, type Event } from 'electron'
import { isWindowInAnyFullScreen } from './mac-notch-fullscreen'
import { rectHasVisibleAreaOnAnyDisplay, type WindowRect } from './window-bounds-validation'

type MinimumSize = { minWidth: number; minHeight: number }

const SAVE_DEBOUNCE_MS = 500

/** Saved bounds worth reopening at: at least minimum size and visible on a current display. */
export function restorableWindowBounds(
  raw: WindowRect | null | undefined,
  { minWidth, minHeight }: MinimumSize,
  logLabel: string
): WindowRect | null {
  if (
    raw &&
    raw.width >= minWidth &&
    raw.height >= minHeight &&
    rectHasVisibleAreaOnAnyDisplay(raw, minWidth / 2, minHeight / 2)
  ) {
    return raw
  }
  if (raw) {
    console.warn(`[${logLabel}] Discarding off-screen/near-min window bounds:`, raw)
  }
  return null
}

/** Debounced save on move and resize, frozen once the window or app starts closing. */
export function rememberWindowBounds(
  window: BrowserWindow,
  { minWidth, minHeight }: MinimumSize,
  save: (bounds: WindowRect) => void
): void {
  // Freeze during teardown so resize events cannot replace remembered bounds with minimum size.
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  let windowClosing = false
  const saveBounds = (): void => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
    }
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      if (
        windowClosing ||
        window.isDestroyed() ||
        window.isMinimized() ||
        isWindowInAnyFullScreen(window)
      ) {
        return
      }
      const bounds = window.getBounds()
      if (bounds.width < minWidth || bounds.height < minHeight) {
        return
      }
      save(bounds)
    }, SAVE_DEBOUNCE_MS)
  }
  window.on('resize', saveBounds)
  window.on('move', saveBounds)

  const freezeBounds = (event?: Event): void => {
    if (event?.defaultPrevented) {
      return
    }
    windowClosing = true
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
  }
  window.on('close', freezeBounds)
  app.on('before-quit', freezeBounds)
  window.once('closed', () => app.removeListener('before-quit', freezeBounds))
}
