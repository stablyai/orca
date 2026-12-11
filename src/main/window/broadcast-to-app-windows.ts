import { BrowserWindow, type WebContents } from 'electron'
import { backendDocumentRole } from '../backend-desktop/backend-desktop-capabilities'

export function isAppWindowWebContents(contents: WebContents): boolean {
  // Unit-test mock windows omit getType/getURL; real Electron offscreen/helper/extension windows expose them.
  if (typeof contents.getType !== 'function' || typeof contents.getURL !== 'function') {
    return true
  }
  return backendDocumentRole(contents) !== null
}

/** Sends an internal IPC event only to trusted Orca app windows (index/space/popout), skipping offscreen browser tabs, hidden helpers, and extension popups. */
export function broadcastToAppWindows(
  channel: string,
  args: unknown[],
  options?: { excludeWebContentsId?: number; onError?: (error: unknown) => void }
): void {
  if (typeof BrowserWindow.getAllWindows !== 'function') {
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    const contents = window.webContents
    if (!contents || contents.isDestroyed?.()) {
      continue
    }
    if (
      options?.excludeWebContentsId !== undefined &&
      contents.id === options.excludeWebContentsId
    ) {
      continue
    }
    if (!isAppWindowWebContents(contents)) {
      continue
    }
    try {
      contents.send(channel, ...args)
    } catch (error) {
      options?.onError?.(error)
    }
  }
}
