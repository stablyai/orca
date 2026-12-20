type WindowLike = { isDestroyed(): boolean; isVisible(): boolean }

/** A hidden panel is still a window: once it is the only one left, it would keep the app from
 *  quitting where closing the last window quits (Windows, Linux), so it has to go. */
export function hiddenPanelHoldsQuit(
  panel: WindowLike | null,
  windows: readonly WindowLike[]
): boolean {
  if (!panel || panel.isDestroyed() || panel.isVisible()) {
    return false
  }
  return windows.every((window) => window === panel || window.isDestroyed())
}
