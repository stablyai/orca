import { app, BaseWindow, type BrowserWindow } from 'electron'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { showWhenAppActive } from './activation/foreground-activation-policy'
import { openAppWindow } from './app-window-factory'
import { hasFullTrustWindow, onAppWindowsChanged } from './app-window-registry'

const FOCUS_SETTLE_MS = 150

function hideWhileOrcaInactive(window: BrowserWindow): () => void {
  let settle: ReturnType<typeof setTimeout> | null = null
  const hide = (): void => {
    settle = null
    if (window.isDestroyed() || !window.isVisible() || BaseWindow.getFocusedWindow()) {
      return
    }
    window.hide()
    showWhenAppActive(window)
  }
  if (process.platform === 'darwin') {
    app.on('did-resign-active', hide)
    return () => app.off('did-resign-active', hide)
  }
  const onBlur = (): void => {
    if (settle) {
      clearTimeout(settle)
    }
    settle = setTimeout(hide, FOCUS_SETTLE_MS)
  }
  app.on('browser-window-blur', onBlur)
  return () => {
    app.off('browser-window-blur', onBlur)
    if (settle) {
      clearTimeout(settle)
    }
  }
}

export function createOrFocusActivityWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
  const stops: (() => void)[] = []
  return openAppWindow({
    kind: 'activity',
    html: 'index.html',
    restore: 'own',
    title: () => translateMain('native.dialog.activityTitle', 'Orca Activity'),
    size: { width: 420, height: 720, minWidth: 320, minHeight: 360 },
    bounds: {
      saved: nativeSettings.getUI().activityWindowBounds,
      save: (bounds) =>
        void nativeSettings.requestCoreWrite({
          kind: 'ui',
          updates: { activityWindowBounds: bounds }
        })
    },
    nativeSettings,
    getKeybindings,
    onOpened: (window) => {
      window.setAlwaysOnTop(true, 'floating')
      window.on('focus', () => {
        if (window.webContents.isCrashed()) {
          window.webContents.reload()
        }
      })
      stops.push(
        hideWhileOrcaInactive(window),
        onAppWindowsChanged(({ type, entry }) => {
          if (type !== 'registered' && entry.trust === 'full' && !hasFullTrustWindow()) {
            window.close()
          }
        })
      )
    },
    onClosed: () => stops.splice(0).forEach((stop) => stop())
  })
}
