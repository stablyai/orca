import { randomUUID } from 'node:crypto'
import { mainI18n } from '../i18n/main-i18n'
import { app, BrowserWindow, nativeTheme } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom } from './companion-window-zoom'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'
import { isMacAppPasteInput } from './editing/mac-app-paste-input'
import {
  appWindowOfKind,
  appWindowTrust,
  assertAppWindowKeyAvailable,
  isSingletonAppWindowKind,
  registerAppWindow,
  type AppWindowKind,
  type AppWindowRestore
} from './app-window-registry'
import {
  rememberWindowBounds,
  restorableWindowBounds
} from './presentation/remembered-window-bounds'
import type { WindowRect } from './presentation/window-bounds-validation'

export type OpenAppWindowOptions = {
  kind: AppWindowKind
  windowKey?: string
  html: string
  // Companion windows get an isolated session so Chromium's per-origin zoom stays local; full windows share the main session.
  partition?: string
  restore: AppWindowRestore
  title: () => string
  size: { width: number; height: number; minWidth: number; minHeight: number }
  // restore: 'own' windows load and save their bounds through these.
  bounds?: { saved: WindowRect | null | undefined; save: (bounds: WindowRect) => void }
  nativeSettings: NativeSettingsProjection | null
  getKeybindings?: () => KeybindingOverrides | undefined
  // Kitty-mode xterm consumes Cmd+V as CSI u, so the Edit menu accelerator never fires.
  routeMacAppPaste?: boolean
  onOpened?: (window: BrowserWindow) => void
  onClosed?: (window: BrowserWindow) => void
}

function focusExisting(window: BrowserWindow): BrowserWindow {
  if (window.webContents.isCrashed()) {
    window.webContents.reload()
  }
  if (window.isMinimized()) {
    window.restore()
  }
  if (!isBackgroundLaunch()) {
    window.focus()
  }
  return window
}

/** Create a registered app window, or focus the live one of a singleton kind. */
export function openAppWindow(options: OpenAppWindowOptions): BrowserWindow {
  const { kind, nativeSettings, size } = options
  const companion = appWindowTrust(kind) === 'companion'
  const existing = isSingletonAppWindowKind(kind) ? appWindowOfKind(kind) : null
  if (existing) {
    return focusExisting(existing)
  }

  const windowKey = options.windowKey ?? (isSingletonAppWindowKind(kind) ? kind : randomUUID())
  // Reject duplicate/empty keys before creating a native BrowserWindow that would leak on throw.
  assertAppWindowKeyAvailable(kind, windowKey)

  const minimum = { minWidth: size.minWidth, minHeight: size.minHeight }
  const savedBounds = options.bounds
    ? restorableWindowBounds(options.bounds.saved, minimum, `${kind}-window`)
    : null

  const window = new BrowserWindow({
    width: savedBounds?.width ?? size.width,
    height: savedBounds?.height ?? size.height,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    ...minimum,
    title: options.title(),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    // Native movable/closable chrome on every platform; these renderers draw no custom titlebar.
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      ...(options.partition ? { partition: options.partition } : {}),
      // No webviews run here; disable embedding and omit host identity so client-placed pages stay mirrors.
      webviewTag: false,
      additionalArguments: sharedPreloadWindowArguments({ windowKey, windowKind: kind })
    }
  })
  registerAppWindow(window, {
    kind,
    restore: options.restore,
    windowKey
  })
  installPrivilegedWindowNavigationPolicy(window.webContents)
  if (companion) {
    // Isolated sessions do not inherit the main session's deny-by-default permission policy.
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
    )
    window.webContents.session.setPermissionCheckHandler(() => false)
  }
  options.onOpened?.(window)

  // Apply persisted app zoom or the window always opens at 100%.
  window.webContents.on('dom-ready', () => {
    if (!window.isDestroyed()) {
      window.webContents.setZoomLevel(nativeSettings?.getUI().uiZoomLevel ?? 0)
    }
  })
  // Compare against last app zoom, not live window zoom, so local changes persist until app-wide zoom actually changes.
  let lastFollowedZoomLevel = nativeSettings?.getUI().uiZoomLevel ?? 0
  const unsubscribeUIChanged = nativeSettings?.onUIChanged((ui) => {
    const level = ui.uiZoomLevel ?? 0
    if (level === lastFollowedZoomLevel) {
      return
    }
    lastFollowedZoomLevel = level
    if (!window.isDestroyed()) {
      window.webContents.setZoomLevel(level)
    }
  })

  if (options.routeMacAppPaste) {
    // Registered before zoom so a zoom chord bound to Cmd+V still pastes.
    window.webContents.on('before-input-event', (event, input) => {
      if (isMacAppPasteInput(input)) {
        event.preventDefault()
        window.webContents.send('ui:appMenuPaste')
      }
    })
  }
  // Full windows keep the renderer's own shortcut routing for zoom.
  if (companion) {
    installCompanionWindowZoom(window, options.getKeybindings)
  }

  window.once('ready-to-show', () => {
    showWindowWithoutStealingFocus(window)
  })

  if (options.bounds) {
    rememberWindowBounds(window, minimum, options.bounds.save)
  }

  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  const updateTitle = (): void => {
    if (!window.isDestroyed()) {
      window.setTitle(options.title())
    }
  }
  mainI18n.on('languageChanged', updateTitle)

  window.on('closed', () => {
    mainI18n.off('languageChanged', updateTitle)
    unsubscribeUIChanged?.()
    options.onClosed?.(window)
  })

  // Match main-window loading: dev server entry versus packaged emitted HTML.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${options.html}`)
  } else {
    void window.loadFile(desktopRendererHtmlPath(options.html))
  }
  return window
}
