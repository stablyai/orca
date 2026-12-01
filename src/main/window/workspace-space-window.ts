import { mainI18n, translateMain } from '../i18n/main-i18n'
import { app, BrowserWindow, nativeTheme, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { UIZoomDirection } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom, zoomCompanionWindow } from './companion-window-zoom'
import { wslHostsWindowArguments } from '../wsl/host-lifecycle/wsl-host-gate'
import { registerProfileUIWindow } from '../startup/profile-startup/profile-ui-windows'

let spaceWindow: BrowserWindow | null = null

export function getWorkspaceSpaceWindow(): BrowserWindow | null {
  return spaceWindow && !spaceWindow.isDestroyed() && !spaceWindow.webContents.isDestroyed()
    ? spaceWindow
    : null
}

export function isWorkspaceSpaceWindowRenderer(sender: WebContents): boolean {
  return getWorkspaceSpaceWindow()?.webContents === sender
}

export function zoomWorkspaceSpaceWindowIfFocused(direction: UIZoomDirection): boolean {
  const window = getWorkspaceSpaceWindow()
  if (!window || !window.isFocused()) {
    return false
  }
  zoomCompanionWindow(window, direction)
  return true
}

export function createOrFocusWorkspaceSpaceWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
  const existing = getWorkspaceSpaceWindow()
  if (existing) {
    if (existing.webContents.isCrashed()) {
      existing.webContents.reload()
    }
    if (existing.isMinimized()) {
      existing.restore()
    }
    if (!isBackgroundLaunch()) {
      existing.focus()
    }
    return existing
  }

  // Serve-only: this window lists saved WSL hosts and their Connect, as the main window does.
  const wslArguments = wslHostsWindowArguments()
  const window = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 700,
    minHeight: 520,
    title: translateMain('native.dialog.spaceTitle', 'Orca Space Beta'),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    webPreferences: {
      preload: join(
        app.getAppPath(),
        app.isPackaged ? 'out/preload/index.js' : '../preload/index.js'
      ),
      sandbox: true,
      partition: 'orca-workspace-space-window',
      webviewTag: false,
      ...(wslArguments.length > 0 ? { additionalArguments: wslArguments } : {})
    }
  })
  spaceWindow = window
  registerProfileUIWindow(window)
  installPrivilegedWindowNavigationPolicy(window.webContents)
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false)
  )
  window.webContents.session.setPermissionCheckHandler(() => false)
  installCompanionWindowZoom(window, getKeybindings)
  window.webContents.on('dom-ready', () => {
    if (!window.isDestroyed()) {
      window.webContents.setZoomLevel(nativeSettings.getUI().uiZoomLevel ?? 0)
    }
  })
  let lastFollowedZoomLevel = nativeSettings.getUI().uiZoomLevel ?? 0
  const offUIChanged = nativeSettings.onUIChanged((ui) => {
    const level = ui.uiZoomLevel ?? 0
    if (level !== lastFollowedZoomLevel && !window.isDestroyed()) {
      lastFollowedZoomLevel = level
      window.webContents.setZoomLevel(level)
    }
  })
  window.once('ready-to-show', () => showWindowWithoutStealingFocus(window))
  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  const updateTitle = (): void => {
    if (!window.isDestroyed()) {
      window.setTitle(translateMain('native.dialog.spaceTitle', 'Orca Space Beta'))
    }
  }
  mainI18n.on('languageChanged', updateTitle)

  window.on('closed', () => {
    mainI18n.off('languageChanged', updateTitle)
    offUIChanged()
    if (spaceWindow === window) {
      spaceWindow = null
      sendToTrustedUIRenderer('workspaceSpace:windowClosed', null)
    }
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/space.html`)
  } else {
    void window.loadFile(
      join(app.getAppPath(), app.isPackaged ? 'out/renderer/space.html' : '../renderer/space.html')
    )
  }
  return window
}

export function closeWorkspaceSpaceWindow(): void {
  getWorkspaceSpaceWindow()?.close()
}
