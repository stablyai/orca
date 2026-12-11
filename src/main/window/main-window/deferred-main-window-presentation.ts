import type { BrowserWindow } from 'electron'

const deferredPresentations = new WeakMap<BrowserWindow, () => void>()

export function deferMainWindowPresentation(window: BrowserWindow, restore: () => void): void {
  deferredPresentations.set(window, restore)
  window.once('closed', () => deferredPresentations.delete(window))
}

export function restoreDeferredMainWindowPresentation(window: BrowserWindow): void {
  const restore = deferredPresentations.get(window)
  deferredPresentations.delete(window)
  restore?.()
}
