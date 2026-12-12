import { mainI18n, translateMain } from '../i18n/main-i18n'
import { app, BrowserWindow, nativeTheme, type WebContents, type Event } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { rectHasVisibleAreaOnAnyDisplay } from './presentation/window-bounds-validation'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import type { UIZoomDirection } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom, zoomCompanionWindow } from './companion-window-zoom'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'
import { isMacAppPasteInput } from './editing/mac-app-paste-input'
import { sendAppMenuPasteRequest } from './editing/app-menu-paste-request'

const MIN_WIDTH = 480
const MIN_HEIGHT = 360
const DEFAULT_WIDTH = 960
const DEFAULT_HEIGHT = 720
const DASHBOARD_POPOUT_PARTITION = 'orca-dashboard-popout'

// Reuse the companion window across Pop Out requests.
let dashboardPopoutWindow: BrowserWindow | null = null
// A starting quit can still be cancelled by the main window; the popout then closes with it.
let quitCloseDeferred = false

/** Live popout for snapshot relaying, or null. */
export function getDashboardPopoutWindow(): BrowserWindow | null {
  return dashboardPopoutWindow &&
    !dashboardPopoutWindow.isDestroyed() &&
    !dashboardPopoutWindow.webContents.isDestroyed()
    ? dashboardPopoutWindow
    : null
}

export function isDashboardPopoutRenderer(sender: WebContents): boolean {
  return getDashboardPopoutWindow()?.webContents === sender
}

/** Zoom the focused popout; return false so menu actions can fall back to the main window. */
export function zoomDashboardPopoutIfFocused(direction: UIZoomDirection): boolean {
  const popout = getDashboardPopoutWindow()
  if (!popout || !popout.isFocused()) {
    return false
  }
  zoomCompanionWindow(popout, direction)
  return true
}

// In-process listeners (the dashboard relay clears its cached snapshot on close).
const popoutOpenListeners = new Set<(open: boolean) => void>()

/** Subscribe to pop-out open/close transitions in the main process. */
export function onDashboardPopoutOpenChanged(listener: (open: boolean) => void): () => void {
  popoutOpenListeners.add(listener)
  return () => popoutOpenListeners.delete(listener)
}

// The main renderer publishes snapshots only while open; notify its exact trusted window before local listeners.
function broadcastPopoutOpenChanged(open: boolean): void {
  sendToTrustedUIRenderer('dashboard:popoutOpenChanged', open)
  for (const listener of popoutOpenListeners) {
    listener(open)
  }
}

function loadDashboardPopout(window: BrowserWindow): void {
  // Match main-window loading: dev server entry versus packaged emitted HTML.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/popout.html`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('popout.html'))
  }
}

function resolveRestoredBounds(nativeSettings: NativeSettingsProjection | null): {
  x: number
  y: number
  width: number
  height: number
} | null {
  const raw = nativeSettings?.getUI().dashboardPopoutBounds ?? null
  if (
    raw &&
    raw.width >= MIN_WIDTH &&
    raw.height >= MIN_HEIGHT &&
    rectHasVisibleAreaOnAnyDisplay(raw, MIN_WIDTH / 2, MIN_HEIGHT / 2)
  ) {
    return raw
  }
  if (raw) {
    console.warn('[dashboard-popout] Discarding off-screen/near-min popout bounds:', raw)
  }
  return null
}

/** Reuse a native-framed companion window with the main preload and its own popout.html renderer. */
export function createOrFocusDashboardPopout(
  nativeSettings: NativeSettingsProjection | null,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  if (dashboardPopoutWindow && !dashboardPopoutWindow.isDestroyed()) {
    if (dashboardPopoutWindow.webContents.isCrashed()) {
      dashboardPopoutWindow.webContents.reload()
    }
    if (dashboardPopoutWindow.isMinimized()) {
      dashboardPopoutWindow.restore()
    }
    if (!isBackgroundLaunch()) {
      dashboardPopoutWindow.focus()
    }
    return dashboardPopoutWindow
  }

  const savedBounds = resolveRestoredBounds(nativeSettings)

  // Serve-only: this window lists saved WSL hosts and their Connect, as the main window does.
  const window = new BrowserWindow({
    width: savedBounds?.width ?? DEFAULT_WIDTH,
    height: savedBounds?.height ?? DEFAULT_HEIGHT,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard'),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    // Use native movable/closable chrome on every platform; the popout renders no custom titlebar.
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      // Chromium shares zoom by origin; isolate the session to keep popout zoom local.
      partition: DASHBOARD_POPOUT_PARTITION,
      // No webviews run here; disable embedding and omit host identity so client-placed pages stay mirrors.
      webviewTag: false,
      additionalArguments: sharedPreloadWindowArguments()
    }
  })
  installPrivilegedWindowNavigationPolicy(window.webContents)
  // Isolated sessions do not inherit the main session's deny-by-default permission policy.
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false)
  )
  window.webContents.session.setPermissionCheckHandler(() => false)
  dashboardPopoutWindow = window
  broadcastPopoutOpenChanged(true)

  // Apply persisted app zoom or the popout always opens at 100%.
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

  // No renderer shortcut routing exists here; handle paste and yield everything else.
  window.webContents.on('before-input-event', (event, input) => {
    if (isMacAppPasteInput(input)) {
      // Kitty-mode xterm encodes Cmd+V as CSI u and consumes it, so the Edit menu accelerator never fires.
      event.preventDefault()
      sendAppMenuPasteRequest(window.webContents)
    }
  })
  installCompanionWindowZoom(window, options.getKeybindings)

  window.once('ready-to-show', () => {
    showWindowWithoutStealingFocus(window)
  })

  // Freeze/debounce remembered bounds during teardown so resize events cannot replace them with minimum size.
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  let windowClosing = false
  const saveBounds = (): void => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
    }
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      if (windowClosing || window.isDestroyed() || window.isMinimized() || window.isFullScreen()) {
        return
      }
      const bounds = window.getBounds()
      if (bounds.width < MIN_WIDTH || bounds.height < MIN_HEIGHT) {
        return
      }
      void nativeSettings?.requestCoreWrite({
        kind: 'ui',
        updates: { dashboardPopoutBounds: bounds }
      })
    }, 500)
  }
  window.on('resize', saveBounds)
  window.on('move', saveBounds)

  const freezeBounds = (event?: Event): void => {
    if (event?.defaultPrevented) {
      return
    }
    windowClosing = true
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
  }
  window.on('close', (event) => {
    if (quitCloseDeferred) {
      quitCloseDeferred = false
      event.preventDefault()
      windowClosing = false
      return
    }
    freezeBounds(event)
  })
  const onBeforeQuit = (event: Event): void => {
    freezeBounds(event)
    quitCloseDeferred = !event.defaultPrevented
  }
  app.on('before-quit', onBeforeQuit)

  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  const updateTitle = (): void => {
    if (!window.isDestroyed()) {
      window.setTitle(translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard'))
    }
  }
  mainI18n.on('languageChanged', updateTitle)

  window.on('closed', () => {
    mainI18n.off('languageChanged', updateTitle)
    app.removeListener('before-quit', onBeforeQuit)
    quitCloseDeferred = false
    unsubscribeUIChanged?.()
    if (dashboardPopoutWindow === window) {
      dashboardPopoutWindow = null
    }
    broadcastPopoutOpenChanged(false)
  })

  loadDashboardPopout(window)
  return window
}

/** Close with the owning main window so the dashboard cannot become orphaned. */
export function closeDashboardPopout(): void {
  quitCloseDeferred = false
  if (dashboardPopoutWindow && !dashboardPopoutWindow.isDestroyed()) {
    dashboardPopoutWindow.close()
  }
  dashboardPopoutWindow = null
}
