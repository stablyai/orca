import type { Rectangle } from 'electron'

// Windows reports the first click of a double click on its own, before the double click. Waiting
// this long before opening lets a double click open Orca without the panel flashing first.
// Electron does not expose the system double-click time, so this is the Windows default.
// Set it to 0 to open the panel at once instead; a double click then closes the panel it opened.
export const WINDOWS_PANEL_OPEN_DELAY_MS = 500

export type WindowsTrayClickActions = {
  /** True when a click now should close the panel rather than open it. */
  clickCloses: () => boolean
  openPanel: (anchor: Rectangle) => void
  closePanel: () => void
  openWindow: () => void
}

export type WindowsTrayClickRouter = {
  click: (anchor: Rectangle) => void
  doubleClick: () => void
  /** Drops a panel open that is still waiting out the double-click time. */
  cancel: () => void
}

/** Single click toggles the panel, double click opens Orca; both on the same icon. */
export function createWindowsTrayClickRouter(
  actions: WindowsTrayClickActions,
  openDelayMs: number = WINDOWS_PANEL_OPEN_DELAY_MS
): WindowsTrayClickRouter {
  let pendingOpen: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    if (pendingOpen) {
      clearTimeout(pendingOpen)
      pendingOpen = null
    }
  }
  return {
    click: (anchor) => {
      // A second click inside the wait is part of a double click, which opens Orca instead.
      if (pendingOpen) {
        return
      }
      // Closing never waits: a double click that follows still opens Orca, with nothing to flash.
      if (actions.clickCloses()) {
        actions.closePanel()
        return
      }
      pendingOpen = setTimeout(() => {
        pendingOpen = null
        actions.openPanel(anchor)
      }, openDelayMs)
    },
    doubleClick: () => {
      cancel()
      actions.closePanel()
      actions.openWindow()
    },
    cancel
  }
}
