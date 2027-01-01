import { BrowserWindow, webContents, type BaseWindow, type WebContents } from 'electron'
import {
  getNativePopupQuitSurface,
  type NativePopupQuitSurface
} from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'

export function getDesktopHoldQuitInspectee(contents: WebContents): WebContents | undefined {
  return webContents
    .getAllWebContents()
    .find((candidate) => !candidate.isDestroyed() && candidate.devToolsWebContents === contents)
}

export function getDesktopHoldQuitSurface(
  contents: WebContents
): (NativePopupQuitSurface & { renderer?: WebContents }) | null {
  if (contents.isDestroyed()) {
    return null
  }
  const owner = getDesktopHoldQuitInspectee(contents) ?? contents
  const popup = getNativePopupQuitSurface(owner)
  if (popup) {
    return popup.window.isDestroyed() ? null : popup
  }
  const host = owner.hostWebContents ?? owner
  if (host.isDestroyed()) {
    return null
  }
  // BrowserWindow.fromWebContents delegates to BaseWindow.fromWebContents and returns plain BaseWindows without webContents.
  const window: (BaseWindow & { webContents?: WebContents }) | null =
    BrowserWindow.fromWebContents(host)
  if (!window || window.isDestroyed() || !window.webContents || window.webContents.isDestroyed()) {
    return null
  }
  const renderer = window.webContents
  return {
    window,
    renderer,
    notice: (notice) => {
      if (!renderer.isDestroyed()) {
        renderer.send('ui:holdQuitNotice', notice)
      }
    }
  }
}

export function isDesktopHoldQuitSurfaceFocused(contents: WebContents): boolean {
  const surface = getDesktopHoldQuitSurface(contents)
  return Boolean(
    surface &&
    (getDesktopHoldQuitInspectee(contents) ? contents.isFocused() : surface.window.isFocused())
  )
}

export function hasFocusedDesktopHoldQuitSurface(): boolean {
  return webContents.getAllWebContents().some(isDesktopHoldQuitSurfaceFocused)
}

export function observeDesktopHoldQuitWindowLifecycle(
  window: BaseWindow,
  onChange: () => void
): () => void {
  window.on('focus', onChange)
  window.on('blur', onChange)
  window.on('show', onChange)
  window.on('hide', onChange)
  window.on('minimize', onChange)
  window.on('restore', onChange)
  window.on('closed', onChange)
  return () => {
    window.off('focus', onChange)
    window.off('blur', onChange)
    window.off('show', onChange)
    window.off('hide', onChange)
    window.off('minimize', onChange)
    window.off('restore', onChange)
    window.off('closed', onChange)
  }
}
