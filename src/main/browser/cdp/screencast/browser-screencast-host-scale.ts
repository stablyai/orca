import { BrowserWindow, screen, webContents, type WebContents } from 'electron'

type WindowScale = { scale: number; listeners: Set<() => void>; check: () => void }
const reportedRatios = new WeakMap<WebContents, number>()
const windows = new Map<BrowserWindow, WindowScale>()

function windowOf(guest: WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(guest.hostWebContents ?? guest)
}

export function reportScreencastHostPixelRatio(renderer: WebContents, ratio: number): void {
  const window = BrowserWindow.fromWebContents(renderer)
  if (!window || window.webContents !== renderer) {
    return
  }
  reportedRatios.set(renderer, ratio)
  windows.get(window)?.check()
}

function readWindowScale(window: BrowserWindow): number {
  const ratio = reportedRatios.get(window.webContents)
  return ratio !== undefined
    ? ratio / window.webContents.getZoomFactor()
    : screen.getDisplayMatching(window.getBounds()).scaleFactor
}

export function readScreencastHostDeviceScaleFactor(guest: WebContents): number {
  // Server windows use offscreen:true, whose compositor defaults to 1 regardless of the display.
  if (guest.isOffscreen()) {
    return 1
  }
  const window = windowOf(guest)
  return window ? (windows.get(window)?.scale ?? readWindowScale(window)) : 1
}

function watchScale(guest: WebContents, listener: () => void): () => void {
  const window = guest.isOffscreen() ? null : windowOf(guest)
  if (!window) {
    return () => {}
  }
  let state = windows.get(window)
  if (!state) {
    const check = (): void => {
      if (window.isDestroyed()) {
        return
      }
      const next = readWindowScale(window)
      const current = windows.get(window)
      if (!current || current.scale === next) {
        return
      }
      current.scale = next
      for (const notify of current.listeners) {
        notify()
      }
    }
    state = { scale: readScreencastHostDeviceScaleFactor(guest), listeners: new Set(), check }
    windows.set(window, state)
    window.on('move', check)
    screen.on('display-metrics-changed', check)
  }
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
    if (state.listeners.size !== 0) {
      return
    }
    windows.delete(window)
    window.removeListener('move', state.check)
    screen.removeListener('display-metrics-changed', state.check)
  }
}

export const screencastHostDisplay = {
  browserGuestDeviceScaleFactor: (guestId: number): number => {
    const guest = webContents.fromId(guestId)
    return guest && !guest.isDestroyed() ? readScreencastHostDeviceScaleFactor(guest) : 1
  },
  watchBrowserGuestDeviceScaleFactor: (guestId: number, listener: () => void): (() => void) => {
    const guest = webContents.fromId(guestId)
    return guest && !guest.isDestroyed() ? watchScale(guest, listener) : () => {}
  }
}
