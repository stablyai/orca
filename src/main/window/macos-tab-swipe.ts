import { app, screen, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const requireNative = createRequire(import.meta.url)

export function installMacTabSwipe(window: BrowserWindow): void {
  if (process.platform !== 'darwin') {
    return
  }
  try {
    const addon: unknown = requireNative(
      join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
        'orca_tab_swipe.node'
      )
    )
    if (
      typeof addon !== 'object' ||
      addon === null ||
      !('install' in addon) ||
      typeof addon.install !== 'function'
    ) {
      throw new Error('Invalid macOS tab swipe addon')
    }
    addon.install(window.getNativeWindowHandle(), (direction: -1 | 1) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) {
        return
      }
      const pointer = screen.getCursorScreenPoint()
      const bounds = window.getContentBounds()
      const zoom = window.webContents.getZoomFactor()
      const x = (pointer.x - bounds.x) / zoom
      const y = (pointer.y - bounds.y) / zoom
      window.webContents.send('ui:tabStripSwipe', direction, x, y)
    })
  } catch (error) {
    console.warn('[tab-swipe] Could not install the macOS swipe recognizer:', error)
  }
}
