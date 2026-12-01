import { mainI18n, translateMain } from '../i18n/main-i18n'
import { app, BrowserWindow, nativeTheme, type WebContents, type Event } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { rectHasVisibleAreaOnAnyDisplay } from './presentation/window-bounds-validation'
import { installWebviewHostSecurity } from './security/main-window-webview-security'
import type { UIZoomDirection } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom, zoomCompanionWindow } from './companion-window-zoom'
import { isMacAppPasteInput } from './editing/mac-app-paste-input'
import { registerBrowserPopoutRendererWebContentsId } from '../ipc/browser/browser-renderer-trust'

const MIN_WIDTH = 480
const MIN_HEIGHT = 360
const DEFAULT_WIDTH = 1100
const DEFAULT_HEIGHT = 760

type BrowserPopoutBounds = { x: number; y: number; width: number; height: number }

const popoutWindowsByPageId = new Map<string, BrowserWindow>()
const popoutListeners = new Set<(pageId: string, open: boolean) => void>()

function isLive(window: BrowserWindow | undefined): window is BrowserWindow {
  return Boolean(window && !window.isDestroyed() && !window.webContents.isDestroyed())
}

export function getBrowserPagePopoutWindow(pageId: string): BrowserWindow | null {
  const window = popoutWindowsByPageId.get(pageId)
  return isLive(window) ? window : null
}

/** The popout window a renderer belongs to, or null for any other sender. */
export function findBrowserPagePopoutByRenderer(
  sender: WebContents
): { pageId: string; window: BrowserWindow } | null {
  for (const [pageId, window] of popoutWindowsByPageId) {
    if (isLive(window) && window.webContents === sender) {
      return { pageId, window }
    }
  }
  return null
}

export function isBrowserPagePopoutWindow(window: BrowserWindow | null | undefined): boolean {
  return Boolean(window && [...popoutWindowsByPageId.values()].includes(window))
}

/** Zoom the focused popout; false lets menu actions fall back to the main window. */
export function zoomBrowserPagePopoutIfFocused(direction: UIZoomDirection): boolean {
  for (const window of popoutWindowsByPageId.values()) {
    if (isLive(window) && window.isFocused()) {
      zoomCompanionWindow(window, direction)
      return true
    }
  }
  return false
}

export function onBrowserPagePopoutOpenChanged(
  listener: (pageId: string, open: boolean) => void
): () => void {
  popoutListeners.add(listener)
  return () => popoutListeners.delete(listener)
}

function notifyOpenChanged(pageId: string, open: boolean): void {
  for (const listener of popoutListeners) {
    listener(pageId, open)
  }
}

function loadBrowserPopout(window: BrowserWindow, pageId: string): void {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(
      `${process.env.ELECTRON_RENDERER_URL}/browser-popout.html?pageId=${encodeURIComponent(pageId)}`
    )
  } else {
    void window.loadFile(desktopRendererHtmlPath('browser-popout.html'), { query: { pageId } })
  }
}

function resolveRestoredBounds(
  nativeSettings: NativeSettingsProjection | null
): BrowserPopoutBounds | null {
  const raw = nativeSettings?.getUI().browserPopoutBounds ?? null
  if (
    raw &&
    raw.width >= MIN_WIDTH &&
    raw.height >= MIN_HEIGHT &&
    rectHasVisibleAreaOnAnyDisplay(raw, MIN_WIDTH / 2, MIN_HEIGHT / 2)
  ) {
    return raw
  }
  if (raw) {
    console.warn('[browser-popout] Discarding off-screen/near-min popout bounds:', raw)
  }
  return null
}

function popoutTitle(): string {
  return translateMain('native.dialog.browserPopoutTitle', 'Orca Browser')
}

/** One native-framed companion window per browser page; focuses the existing window for a repeat request. */
export function createOrFocusBrowserPagePopout(
  pageId: string,
  nativeSettings: NativeSettingsProjection | null,
  options: {
    getKeybindings?: () => KeybindingOverrides | undefined
    /** Runs while the guest is still alive, so the page can hand its history back. */
    beforeClose?: () => void
  } = {}
): BrowserWindow {
  const existing = getBrowserPagePopoutWindow(pageId)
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

  const savedBounds = resolveRestoredBounds(nativeSettings)
  const window = new BrowserWindow({
    width: savedBounds?.width ?? DEFAULT_WIDTH,
    height: savedBounds?.height ?? DEFAULT_HEIGHT,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: popoutTitle(),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      // Guests live in the profile partitions the page already uses; only the browser-page attach is admitted.
      webviewTag: true
    }
  })
  popoutWindowsByPageId.set(pageId, window)
  const rendererId = window.webContents.id
  const releaseTrust = registerBrowserPopoutRendererWebContentsId(rendererId)
  installWebviewHostSecurity(window, { browserPagesOnly: true })
  notifyOpenChanged(pageId, true)

  window.webContents.on('dom-ready', () => {
    if (!window.isDestroyed()) {
      window.webContents.setZoomLevel(nativeSettings?.getUI().uiZoomLevel ?? 0)
    }
  })
  window.webContents.on('before-input-event', (event, input) => {
    if (isMacAppPasteInput(input)) {
      event.preventDefault()
      window.webContents.send('ui:appMenuPaste')
    }
  })
  installCompanionWindowZoom(window, options.getKeybindings)
  // A dead popout renderer cannot own the guest; hand the page back to its tab.
  window.webContents.on('render-process-gone', () => {
    if (!window.isDestroyed()) {
      window.close()
    }
  })

  window.once('ready-to-show', () => {
    showWindowWithoutStealingFocus(window)
  })

  // Freeze bounds during teardown so resize events cannot replace them with the minimum size.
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
        updates: { browserPopoutBounds: bounds }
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
  window.on('close', () => options.beforeClose?.())
  app.on('before-quit', freezeBounds)

  // The page's title shows in the popout's own chrome, not the native title.
  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  const updateTitle = (): void => {
    if (!window.isDestroyed()) {
      window.setTitle(popoutTitle())
    }
  }
  mainI18n.on('languageChanged', updateTitle)

  window.on('closed', () => {
    mainI18n.off('languageChanged', updateTitle)
    app.removeListener('before-quit', freezeBounds)
    releaseTrust()
    if (popoutWindowsByPageId.get(pageId) === window) {
      popoutWindowsByPageId.delete(pageId)
    }
    notifyOpenChanged(pageId, false)
  })

  loadBrowserPopout(window, pageId)
  return window
}

export function closeBrowserPagePopout(pageId: string): void {
  const window = popoutWindowsByPageId.get(pageId)
  if (isLive(window)) {
    window.close()
  }
}

/** Close with the main window so no popout outlives the renderer that owns its page. */
export function closeAllBrowserPagePopouts(): void {
  for (const window of popoutWindowsByPageId.values()) {
    if (!window.isDestroyed()) {
      window.close()
    }
  }
}
