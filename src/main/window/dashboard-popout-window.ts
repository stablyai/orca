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

/** The Agent Dashboard's pop-out, or the Bots board's: one window each, same chrome and relay. */
export type DashboardPopoutKind = 'agents' | 'bots'

const KINDS = {
  agents: {
    boundsKey: 'dashboardPopoutBounds',
    openChannel: 'dashboard:popoutOpenChanged',
    query: undefined,
    title: () => translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard')
  },
  bots: {
    boundsKey: 'botDashboardPopoutBounds',
    openChannel: 'botDashboard:popoutOpenChanged',
    query: { board: 'bots' },
    title: () => translateMain('native.dialog.botDashboardTitle', 'Orca Bots board')
  }
} as const

// Reuse each companion window across Pop Out requests.
const popoutWindows: Record<DashboardPopoutKind, BrowserWindow | null> = {
  agents: null,
  bots: null
}

/** Live popout for snapshot relaying, or null. */
export function getDashboardPopoutWindow(
  kind: DashboardPopoutKind = 'agents'
): BrowserWindow | null {
  const window = popoutWindows[kind]
  return window && !window.isDestroyed() && !window.webContents.isDestroyed() ? window : null
}

/** The Agent Dashboard pop-out alone: agent-only relays (terminal preview, acks) stay its own. */
export function isDashboardPopoutRenderer(
  sender: WebContents,
  kind: DashboardPopoutKind = 'agents'
): boolean {
  return getDashboardPopoutWindow(kind)?.webContents === sender
}

/** Either board's pop-out, for what every companion window needs (settings, clipboard text). */
export function isAnyDashboardPopoutRenderer(sender: WebContents): boolean {
  return isDashboardPopoutRenderer(sender, 'agents') || isDashboardPopoutRenderer(sender, 'bots')
}

/** Zoom the focused popout; return false so menu actions can fall back to the main window. */
export function zoomDashboardPopoutIfFocused(direction: UIZoomDirection): boolean {
  const popout = [getDashboardPopoutWindow('agents'), getDashboardPopoutWindow('bots')].find(
    (window) => window?.isFocused()
  )
  if (!popout) {
    return false
  }
  zoomCompanionWindow(popout, direction)
  return true
}

// In-process listeners (the dashboard relays clear their cached snapshot on close).
const popoutOpenListeners = new Set<(kind: DashboardPopoutKind, open: boolean) => void>()

/** Subscribe to one kind's pop-out open/close transitions in the main process. */
export function onDashboardPopoutOpenChanged(
  listener: (open: boolean) => void,
  kind: DashboardPopoutKind = 'agents'
): () => void {
  const scoped = (changed: DashboardPopoutKind, open: boolean): void => {
    if (changed === kind) {
      listener(open)
    }
  }
  popoutOpenListeners.add(scoped)
  return () => popoutOpenListeners.delete(scoped)
}

// The main renderer publishes snapshots only while open; notify its exact trusted window before local listeners.
function broadcastPopoutOpenChanged(kind: DashboardPopoutKind, open: boolean): void {
  sendToTrustedUIRenderer(KINDS[kind].openChannel, open)
  for (const listener of popoutOpenListeners) {
    listener(kind, open)
  }
}

function loadDashboardPopout(window: BrowserWindow, kind: DashboardPopoutKind): void {
  const query = KINDS[kind].query
  // Match main-window loading: dev server entry versus packaged emitted HTML.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const search = query ? `?${new URLSearchParams(query).toString()}` : ''
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/popout.html${search}`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('popout.html'), query ? { query } : undefined)
  }
}

function resolveRestoredBounds(
  nativeSettings: NativeSettingsProjection | null,
  kind: DashboardPopoutKind
): {
  x: number
  y: number
  width: number
  height: number
} | null {
  const raw = nativeSettings?.getUI()[KINDS[kind].boundsKey] ?? null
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
  options: {
    getKeybindings?: () => KeybindingOverrides | undefined
    /** The user closed this window (its close button or shortcut), not its owner or a quit. */
    onUserClose?: () => void
  } = {},
  kind: DashboardPopoutKind = 'agents'
): BrowserWindow {
  const existing = popoutWindows[kind]
  if (existing && !existing.isDestroyed()) {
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

  const savedBounds = resolveRestoredBounds(nativeSettings, kind)

  // Serve-only: this window lists saved WSL hosts and their Connect, as the main window does.
  const window = new BrowserWindow({
    width: savedBounds?.width ?? DEFAULT_WIDTH,
    height: savedBounds?.height ?? DEFAULT_HEIGHT,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: KINDS[kind].title(),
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
  popoutWindows[kind] = window
  broadcastPopoutOpenChanged(kind, true)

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
        updates: { [KINDS[kind].boundsKey]: bounds }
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
  window.on('close', freezeBounds)
  app.on('before-quit', freezeBounds)
  // A quit or the owning main window closing takes the pop-out along; that is not the user's choice.
  let closedByOwner = false
  const markOwnerClose = (): void => {
    closedByOwner = true
  }
  app.on('before-quit', markOwnerClose)
  ownerCloseMarkers.set(window, markOwnerClose)

  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  const updateTitle = (): void => {
    if (!window.isDestroyed()) {
      window.setTitle(KINDS[kind].title())
    }
  }
  mainI18n.on('languageChanged', updateTitle)

  window.on('closed', () => {
    mainI18n.off('languageChanged', updateTitle)
    app.removeListener('before-quit', freezeBounds)
    app.removeListener('before-quit', markOwnerClose)
    ownerCloseMarkers.delete(window)
    if (!closedByOwner) {
      options.onUserClose?.()
    }
    unsubscribeUIChanged?.()
    if (popoutWindows[kind] === window) {
      popoutWindows[kind] = null
    }
    broadcastPopoutOpenChanged(kind, false)
  })

  loadDashboardPopout(window, kind)
  return window
}

const ownerCloseMarkers = new WeakMap<BrowserWindow, () => void>()

/** Close one board's pop-out; with no kind, both, as the owning main window closes. Not a user close. */
export function closeDashboardPopout(kind?: DashboardPopoutKind): void {
  for (const each of kind ? [kind] : (['agents', 'bots'] as const)) {
    const window = popoutWindows[each]
    if (window && !window.isDestroyed()) {
      ownerCloseMarkers.get(window)?.()
      window.close()
    }
    popoutWindows[each] = null
  }
}
