import type { BrowserWindow } from 'electron'
import { mainWindow } from '../../window/app-window-registry'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'

let openingMainWindow: Promise<BrowserWindow> | null = null

/** Coalesces concurrent opens across the dynamic controller import so two activations cannot create duplicate windows. */
export function openMainWindow(options: MainWindowOpenOptions = {}): Promise<BrowserWindow> {
  if (openingMainWindow) {
    return openingMainWindow
  }
  const existing = mainWindow()
  if (existing && !existing.isDestroyed()) {
    return Promise.resolve(existing)
  }
  let pending: Promise<BrowserWindow> | null = null
  pending = import('./main-window-controller')
    .then(({ openMainWindow: open }) => {
      const current = mainWindow()
      return current && !current.isDestroyed() ? current : open(options)
    })
    .finally(() => {
      if (openingMainWindow === pending) {
        openingMainWindow = null
      }
    })
  openingMainWindow = pending
  return pending
}
