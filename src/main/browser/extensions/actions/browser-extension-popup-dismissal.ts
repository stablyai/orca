import { webContents, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import { onBrowserInputPress } from '../../guest-lifecycle/input/browser-guest-input-gesture'

/** Long enough for an X11 window manager to focus the next window after the popup's blur. */
export const BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS = 100

/** Orca's window, its pages, and views laid over it such as docked DevTools. */
function orcaWindowContents(mainWindow: BrowserWindow): Set<WebContents> {
  const host = mainWindow.webContents
  const contents = new Set([host])
  for (const page of webContents.getAllWebContents()) {
    if (page.hostWebContents === host) {
      contents.add(page)
    }
  }
  for (const view of mainWindow.contentView.children) {
    if (view instanceof WebContentsView) {
      contents.add(view.webContents)
    }
  }
  return contents
}

/**
 * Calls `dismiss` when the popup should close because the user went elsewhere.
 *
 * Why not every blur on Linux: focus-follows-mouse window managers focus Orca's window as soon
 * as the pointer crosses it, so the popup closed before it could be used. There a blur only
 * dismisses once focus has settled outside Orca, and a click or key press in Orca's window, its
 * pages or a docked DevTools pane dismisses it the way a click outside does elsewhere. An agent's
 * injected input is not the user's and never dismisses it (#20595).
 */
export function watchBrowserExtensionPopupDismissal(
  popup: BrowserWindow,
  mainWindow: BrowserWindow,
  dismiss: () => void
): void {
  if (process.platform !== 'linux') {
    popup.on('blur', dismiss)
    return
  }
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const dismissUnlessOrcaFocused = (): void => {
    settleTimer = null
    const orcaFocused =
      (!popup.isDestroyed() && popup.isFocused()) ||
      (!mainWindow.isDestroyed() && mainWindow.isFocused())
    if (!orcaFocused) {
      dismiss()
    }
  }
  const onBlur = (): void => {
    settleTimer ??= setTimeout(dismissUnlessOrcaFocused, BROWSER_EXTENSION_POPUP_FOCUS_SETTLE_MS)
  }
  const stopWatchingInput = [...orcaWindowContents(mainWindow)].map((contents) =>
    onBrowserInputPress(contents, () => {
      if (!isAgentInjectingInput(contents)) {
        dismiss()
      }
    })
  )
  popup.on('blur', onBlur)
  mainWindow.on('blur', onBlur)
  popup.once('closed', () => {
    if (settleTimer) {
      clearTimeout(settleTimer)
    }
    if (!mainWindow.isDestroyed()) {
      mainWindow.off('blur', onBlur)
    }
    for (const stop of stopWatchingInput) {
      stop()
    }
  })
}
