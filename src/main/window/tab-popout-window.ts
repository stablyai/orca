import { app, BrowserWindow, nativeTheme, type WebContents } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import type { UIZoomDirection } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import type { TabPopoutTarget } from '../../shared/app-lifecycle/windows/tab-popout-types'
import { installCompanionWindowZoom, zoomCompanionWindow } from './companion-window-zoom'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'
import { isMacAppPasteInput, isMacAppPlainTextPasteInput } from './editing/mac-app-paste-input'
import { sendAppMenuPasteRequest, authorizePendingNativePaste } from './editing/app-menu-paste-request'
import { buildEditableContextMenuTemplate } from './editing/editable-context-menu'
import { createEditableContextMenuPopup } from './editing/editable-context-menu-popup'

const DEFAULT_WIDTH = 920
const DEFAULT_HEIGHT = 700
const MIN_WIDTH = 420
const MIN_HEIGHT = 320
const TAB_POPOUT_PARTITION = 'orca-tab-popout'

const tabPopoutWindows = new Map<string, BrowserWindow>()
const dockedListeners = new Set<(tabId: string) => void>()

export function getTabPopoutWindow(tabId: string): BrowserWindow | null {
  const win = tabPopoutWindows.get(tabId)
  return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null
}

export function listOpenTabPopoutIds(): string[] {
  return [...tabPopoutWindows.entries()]
    .filter(([, win]) => !win.isDestroyed() && !win.webContents.isDestroyed())
    .map(([tabId]) => tabId)
}

export function listOpenTabPopoutWindows(): BrowserWindow[] {
  return [...tabPopoutWindows.values()].filter(
    (win) => !win.isDestroyed() && !win.webContents.isDestroyed()
  )
}

export function isTabPopoutRenderer(sender: WebContents): boolean {
  for (const win of tabPopoutWindows.values()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents === sender) {
      return true
    }
  }
  return false
}

export function zoomTabPopoutIfFocused(direction: UIZoomDirection): boolean {
  for (const win of tabPopoutWindows.values()) {
    if (!win.isDestroyed() && win.isFocused()) {
      zoomCompanionWindow(win, direction)
      return true
    }
  }
  return false
}

export function onTabPopoutDocked(listener: (tabId: string) => void): () => void {
  dockedListeners.add(listener)
  return () => dockedListeners.delete(listener)
}

function notifyDocked(tabId: string): void {
  sendToTrustedUIRenderer('tabPopout:docked', tabId)
  for (const listener of dockedListeners) {
    listener(tabId)
  }
}

function loadTabPopout(window: BrowserWindow, target: TabPopoutTarget): void {
  const query = new URLSearchParams({
    tabId: target.tabId,
    worktreeId: target.worktreeId,
    title: target.title,
    kind: target.kind,
    ...(target.agent ? { agent: target.agent } : {}),
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    ...(target.sessionId ? { sessionId: target.sessionId } : {}),
    ...(target.ptyId ? { ptyId: target.ptyId } : {})
  })
  const handleLoadFailure = () => {
    dockTabPopoutWindow(target.tabId)
  }
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    window
      .loadURL(`${process.env.ELECTRON_RENDERER_URL}/tab-popout.html?${query.toString()}`)
      .catch(handleLoadFailure)
  } else {
    window
      .loadFile(desktopRendererHtmlPath('tab-popout.html'), {
        query: Object.fromEntries(query.entries())
      })
      .catch(handleLoadFailure)
  }
}

export function createOrFocusTabPopoutWindow(
  target: TabPopoutTarget,
  nativeSettings: NativeSettingsProjection | null,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  const existing = getTabPopoutWindow(target.tabId)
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

  const window = new BrowserWindow({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: target.title,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      partition: TAB_POPOUT_PARTITION,
      webviewTag: false,
      additionalArguments: sharedPreloadWindowArguments()
    }
  })

  tabPopoutWindows.set(target.tabId, window)
  sendToTrustedUIRenderer('tabPopout:opened', target.tabId)
  installPrivilegedWindowNavigationPolicy(window.webContents)
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false)
  )
  window.webContents.session.setPermissionCheckHandler(() => false)
  installCompanionWindowZoom(window, options.getKeybindings)

  const editableContextMenuPopup = createEditableContextMenuPopup(window, window.webContents)
  window.webContents.on('context-menu', (_event, params) => {
    const template = buildEditableContextMenuTemplate(params, window.webContents)
    if (template.length > 0 && !window.isDestroyed()) {
      editableContextMenuPopup.open(template, params)
    }
  })

  window.webContents.on('before-input-event', (event, input) => {
    if (isMacAppPasteInput(input)) {
      event.preventDefault()
      sendAppMenuPasteRequest(window.webContents)
    } else if (isMacAppPlainTextPasteInput(input)) {
      authorizePendingNativePaste(window.webContents)
    }
  })

  window.webContents.on('dom-ready', () => {
    if (!window.isDestroyed() && nativeSettings) {
      window.webContents.setZoomLevel(nativeSettings.getUI().uiZoomLevel ?? 0)
    }
  })
  let lastZoomLevel = nativeSettings?.getUI().uiZoomLevel ?? 0
  const offUIChanged = nativeSettings?.onUIChanged((ui) => {
    const level = ui.uiZoomLevel ?? 0
    if (level !== lastZoomLevel && !window.isDestroyed()) {
      lastZoomLevel = level
      window.webContents.setZoomLevel(level)
    }
  })

  window.once('ready-to-show', () => showWindowWithoutStealingFocus(window))
  window.on('closed', () => {
    editableContextMenuPopup.close()
    offUIChanged?.()
    if (tabPopoutWindows.get(target.tabId) === window) {
      tabPopoutWindows.delete(target.tabId)
      notifyDocked(target.tabId)
    }
  })

  loadTabPopout(window, target)
  return window
}

export function dockTabPopoutWindow(tabId: string): boolean {
  const win = getTabPopoutWindow(tabId)
  if (!win) {
    return false
  }
  win.close()
  return true
}

export function closeAllTabPopoutWindows(): void {
  for (const [, win] of tabPopoutWindows) {
    if (!win.isDestroyed()) {
      win.destroy()
    }
  }
  tabPopoutWindows.clear()
}
