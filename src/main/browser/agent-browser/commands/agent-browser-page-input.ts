import { BrowserWindow, type WebContents } from 'electron'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { waitForGuestFirstPaint } from '../../cdp/debugger/guest-first-paint'
import { enablePageFocusEmulation } from '../../cdp/input/agent-input-focus-guard'
import { isEmbeddedGuest } from '../../cdp/input/guest-direct-key-input'

// Bridge input skips the CDP proxy's queue, so it waits for the first paint itself.
export async function waitForPagePaint(
  browserManager: BrowserManager,
  wc: WebContents,
  webContentsId: number
): Promise<void> {
  await waitForGuestFirstPaint(
    wc,
    (method, params, sessionId) => sendGuestCdpCommand(wc, method, params, sessionId),
    () => browserManager.paintHolds.holdPaintForCapture(webContentsId)
  )
}

// Emulation keeps the page focused for the agent without taking the user's keyboard.
export async function focusPageForPress(
  browserManager: BrowserManager,
  wc: WebContents,
  webContentsId: number
): Promise<() => void> {
  await enablePageFocusEmulation((method, params) => wc.debugger.sendCommand(method, params), wc)
  if (!isEmbeddedGuest(wc)) {
    // Native focus activates and raises a popup or serve window, so only use it inside a focused one.
    // fromWebContents also returns the BaseWindow that hosts a popup's view.
    if (BrowserWindow.fromWebContents(wc)?.isFocused()) {
      wc.focus()
    }
    return () => {}
  }
  return await browserManager.control.guardUserFocusForAgentInput(webContentsId)
}
