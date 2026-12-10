import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { mainI18n } from '../i18n/main-i18n'
import { app, BrowserWindow, nativeTheme } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import { installMainWindowWebviewSecurity } from './security/main-window-webview-security'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom } from './companion-window-zoom'
import {
  installSecondaryFullWindowZoomRouting,
  resolveMainWindowZoomLevel
} from './secondary-window-zoom'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'
import { isMacAppPasteInput } from './editing/mac-app-paste-input'
import { sendAppMenuPasteRequest } from './editing/app-menu-paste-request'
import { getBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { formatBrowserClientHostIdArgument } from '../../shared/browser/client-hosting/browser-client-host-id-argument'
import { isSignInRequiredByManagedPolicy } from '../orca-profiles/managed-policy/managed-policy-state'
import {
  formatWindowMaterialArgument,
  resolveWindowMaterial
} from '../../shared/app-lifecycle/windows/window-material'
import {
  formatHiddenWindowFramePumpArgument,
  shouldPumpHiddenWindowFrames
} from '../../shared/app-lifecycle/windows/hidden-window-frame-pump'
import {
  formatWindowKeyArgument,
  formatWindowKindArgument
} from '../../shared/window-ownership/window-identity-arguments'
import { windowMaterialOptions } from './presentation/window-material-options'
import { rememberWindowMaterial } from './presentation/window-material-suppression'
import { applyAsyncWindowIcon } from './desktop-integration/async-window-icon'
import {
  clampUIZoomLevel,
  uiZoomFactorFromLevel
} from '../../shared/app-lifecycle/windows/ui-zoom-level'
import { ensureAppWindowChromeIpcInstalled } from './app-window-chrome-ipc'
import {
  syncTrafficLightPosition,
  TITLEBAR_CSS_CENTER,
  TRAFFIC_LIGHT_RADIUS,
  TRAFFIC_LIGHT_X
} from './main-window/main-window-visual-lifecycle'
import { stopHiddenWindowFramePumpOnShow } from './visibility/hidden-window-frame-pump'
import { WEB_CONTENTS_MAX_LISTENERS_PER_EVENT } from './web-contents-listener-budget'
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
  // Companion windows get an isolated session; full windows share the main session with isolated zoomMode.
  partition?: string
  restore: AppWindowRestore
  title: () => string
  size: { width: number; height: number; minWidth: number; minHeight: number }
  // restore: 'own' windows load and save their bounds through these; full windows restored by P4 can pass initialBounds.
  bounds?: { saved: WindowRect | null | undefined; save: (bounds: WindowRect) => void }
  initialBounds?: WindowRect | null
  initialMaximized?: boolean
  initialFullScreen?: boolean
  /** Initial zoom level applied on dom-ready; defaults to the main window's current zoom. */
  getInitialZoomLevel?: () => number
  /** When false, caller controls reveal (e.g. O1c waits for transfer commit before raising). Defaults to true. */
  showOnReady?: boolean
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

  const resolvedWindowKey =
    options.windowKey ?? (isSingletonAppWindowKind(kind) ? kind : randomUUID())
  // Reject duplicate/empty keys before creating a native BrowserWindow that would leak on throw.
  assertAppWindowKeyAvailable(kind, resolvedWindowKey)

  const minimum = { minWidth: size.minWidth, minHeight: size.minHeight }
  const savedBounds = options.bounds
    ? restorableWindowBounds(options.bounds.saved, minimum, `${kind}-window`)
    : options.initialBounds
      ? restorableWindowBounds(options.initialBounds, minimum, `${kind}-window`)
      : null

  const fallbackBg = nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff'
  const settings = nativeSettings?.getSettings()
  const windowMaterial = companion
    ? 'off'
    : resolveWindowMaterial(
        settings,
        { platform: process.platform, osRelease: release() },
        nativeTheme.prefersReducedTransparency
      )
  const pumpHiddenFrames = !companion && shouldPumpHiddenWindowFrames(process.env, process.platform)

  const window = new BrowserWindow({
    width: savedBounds?.width ?? size.width,
    height: savedBounds?.height ?? size.height,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    ...minimum,
    title: options.title(),
    show: false,
    autoHideMenuBar: true,
    ...(companion
      ? {
          backgroundColor: fallbackBg
        }
      : {
          acceptFirstMouse: true,
          ...windowMaterialOptions(windowMaterial, process.platform, fallbackBg),
          titleBarStyle:
            process.platform === 'darwin'
              ? 'hiddenInset'
              : process.platform === 'win32'
                ? 'hidden'
                : undefined,
          ...(process.platform === 'linux' ? { frame: false } : {}),
          ...(process.platform === 'darwin'
            ? {
                trafficLightPosition: {
                  x: TRAFFIC_LIGHT_X,
                  y: TITLEBAR_CSS_CENTER - TRAFFIC_LIGHT_RADIUS
                }
              }
            : {})
        }),
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      // Full windows share the main session (no partition) for storage, browser profiles, and permissions.
      ...(companion && options.partition ? { partition: options.partition } : {}),
      // Isolate Chromium's zoom controller per window so full windows sharing the main session zoom independently.
      zoomMode: 'isolated',
      webviewTag: !companion,
      additionalArguments: companion
        ? [
            formatWindowKeyArgument(resolvedWindowKey),
            formatWindowKindArgument(kind),
            ...sharedPreloadWindowArguments()
          ]
        : [
            formatBrowserClientHostIdArgument(getBrowserClientHostId()),
            formatWindowKeyArgument(resolvedWindowKey),
            formatWindowKindArgument(kind),
            ...(isSignInRequiredByManagedPolicy() ? ['--orca-managed-device'] : []),
            ...(windowMaterial === 'off' ? [] : [formatWindowMaterialArgument(windowMaterial)]),
            ...(pumpHiddenFrames ? [formatHiddenWindowFramePumpArgument()] : []),
            ...sharedPreloadWindowArguments()
          ]
    }
  })

  if (!companion) {
    ensureAppWindowChromeIpcInstalled()
    rememberWindowMaterial(window, windowMaterial)
    window.setMaxListeners(WEB_CONTENTS_MAX_LISTENERS_PER_EVENT)
    window.webContents.setMaxListeners(WEB_CONTENTS_MAX_LISTENERS_PER_EVENT)
  }

  registerAppWindow(window, {
    kind,
    restore: options.restore,
    windowKey: resolvedWindowKey
  })
  installPrivilegedWindowNavigationPolicy(window.webContents)
  if (companion) {
    // Isolated sessions do not inherit the main session's deny-by-default permission policy.
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
    )
    window.webContents.session.setPermissionCheckHandler(() => false)
  } else {
    applyAsyncWindowIcon(window, settings?.appIcon)
    installMainWindowWebviewSecurity(window)
    if (pumpHiddenFrames) {
      stopHiddenWindowFramePumpOnShow(window)
    }
    if (process.platform === 'darwin') {
      window.webContents.setBackgroundThrottling(true)
    }
  }
  options.onOpened?.(window)

  // Apply this window's saved zoom (or main's current zoom for a newly opened window) on load/reload.
  window.webContents.on('dom-ready', () => {
    if (!window.isDestroyed()) {
      const level = clampUIZoomLevel(
        options.getInitialZoomLevel?.() ?? resolveMainWindowZoomLevel(nativeSettings)
      )
      window.webContents.setZoomLevel(level)
      if (!companion && process.platform === 'darwin') {
        syncTrafficLightPosition(window, uiZoomFactorFromLevel(level))
      }
    }
  })
  if (!companion) {
    window.on('maximize', () => {
      if (!window.isDestroyed()) {
        window.webContents.send('window:maximize-changed', true)
      }
    })
    window.on('unmaximize', () => {
      if (!window.isDestroyed()) {
        window.webContents.send('window:maximize-changed', false)
      }
    })
    window.on('enter-full-screen', () => {
      if (!window.isDestroyed()) {
        window.webContents.send('window:fullscreen-changed', true)
      }
    })
    window.on('leave-full-screen', () => {
      if (!window.isDestroyed()) {
        window.webContents.send('window:fullscreen-changed', false)
      }
    })
  }

  if (options.routeMacAppPaste) {
    // Registered before zoom so a zoom chord bound to Cmd+V still pastes.
    window.webContents.on('before-input-event', (event, input) => {
      if (isMacAppPasteInput(input)) {
        event.preventDefault()
        sendAppMenuPasteRequest(window.webContents)
      }
    })
  }
  let disposeZoomRouting: (() => void) | null = null
  if (companion) {
    installCompanionWindowZoom(window, options.getKeybindings)
  } else {
    disposeZoomRouting = installSecondaryFullWindowZoomRouting(window, {
      nativeSettings,
      getKeybindings: options.getKeybindings
    })
  }

  if (options.showOnReady !== false) {
    window.once('ready-to-show', () => {
      if (options.initialFullScreen && !isBackgroundLaunch()) {
        window.setFullScreen(true)
      } else if (options.initialMaximized && !isBackgroundLaunch()) {
        window.maximize()
      }
      showWindowWithoutStealingFocus(window)
    })
  }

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
    disposeZoomRouting?.()
    options.onClosed?.(window)
  })

  // Match main-window loading: dev server entry versus packaged emitted HTML.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const devUrl =
      options.html === 'index.html'
        ? process.env.ELECTRON_RENDERER_URL
        : `${process.env.ELECTRON_RENDERER_URL}/${options.html}`
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(desktopRendererHtmlPath(options.html))
  }
  return window
}
