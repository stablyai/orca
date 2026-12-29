/// <reference types="chrome" />
import { BrowserWindow } from 'electron'
import { normalizeBrowserNavigationUrl } from '#shared/browser/navigation/browser-url'
import { isSameExtensionNavigation } from '#shared/browser/extensions/browser-extension-url'
import {
  isBackgroundLaunch,
  showWhenAppActive,
  showWindowWithoutStealingFocus
} from '../../../window/activation/foreground-activation-policy'
import { markNativeBrowserPopupWindow } from '../../guest-lifecycle/popups/presentation/native-browser-popup-windows'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import { syncBrowserExtensionActiveTabs } from '../api-runtime/browser-extension-contexts'
import { recordBrowserSessionInput } from '../../guest-lifecycle/input/browser-guest-input-gesture'

/** chrome.windows constants. */
export const WINDOW_ID_NONE = -1
export const WINDOW_ID_CURRENT = -2

export type BrowserExtensionWindowEntry = {
  window: BrowserWindow
  type: 'normal' | 'popup'
  /** Orca's own window: every browser tab lives here and extensions may not close it. */
  isMain: boolean
}

type PopoutState = { window: BrowserWindow; session: Electron.Session; type: 'normal' | 'popup' }

let mainWindow: BrowserWindow | null = null
let focusCount = 0
/** When each window last took focus, as a running count; picks each profile's last-focused window. */
const focusOrderByWindowId = new Map<number, number>()
const popoutsByWindowId = new Map<number, PopoutState>()
const popoutsBySession = new WeakMap<Electron.Session, Set<BrowserWindow>>()
const watchedWindows = new WeakSet<BrowserWindow>()
const BOUNDS_EVENT_DELAY_MS = 150

function isOrcaWindowFocused(): boolean {
  return (
    Boolean(mainWindow?.isFocused()) ||
    [...popoutsByWindowId.values()].some((p) => p.window.isFocused())
  )
}

// Why one closed listener per window: Orca's core already puts ~9 on the main window, so extras trip Node's leak warning.
function watchWindowEvents(
  window: BrowserWindow,
  /** A popout's events reach only its profile; the main window's reach every profile. */
  sess: Electron.Session | undefined,
  onClosed?: () => void
): void {
  if (watchedWindows.has(window)) {
    return
  }
  watchedWindows.add(window)
  const windowId = window.id
  let boundsTimer: NodeJS.Timeout | undefined
  const emitBounds = (): void => {
    clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      const entry = findWindow(windowId)
      if (entry) {
        emitBrowserExtensionEvent({ session: sess }, 'windows', 'onBoundsChanged', [
          describeBrowserExtensionWindow(entry)
        ])
      }
    }, BOUNDS_EVENT_DELAY_MS)
  }
  window.on('focus', () => {
    focusOrderByWindowId.set(windowId, ++focusCount)
    emitBrowserExtensionEvent({ session: sess }, 'windows', 'onFocusChanged', [windowId])
  })
  window.on('blur', () => {
    setImmediate(() => {
      if (!isOrcaWindowFocused()) {
        emitBrowserExtensionEvent({}, 'windows', 'onFocusChanged', [WINDOW_ID_NONE])
      }
    })
  })
  window.on('resize', emitBounds)
  window.on('move', emitBounds)
  window.once('closed', () => {
    clearTimeout(boundsTimer)
    focusOrderByWindowId.delete(windowId)
    onClosed?.()
  })
}

/**
 * Called when Orca creates its main window; tabs.* and windows.* answer relative to it. Tracked
 * on late enable too, since switching extensions on does not recreate the window.
 */
export function trackBrowserExtensionMainWindow(window: BrowserWindow): void {
  mainWindow = window
  syncBrowserExtensionActiveTabs()
  watchWindowEvents(window, undefined, () => {
    if (mainWindow === window) {
      mainWindow = null
      syncBrowserExtensionActiveTabs()
    }
  })
}

export function getBrowserExtensionMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

function findWindow(windowId: number): BrowserExtensionWindowEntry | null {
  const main = getBrowserExtensionMainWindow()
  if (main && main.id === windowId) {
    return { window: main, type: 'normal', isMain: true }
  }
  const popout = popoutsByWindowId.get(windowId)
  return popout && !popout.window.isDestroyed()
    ? { window: popout.window, type: popout.type, isMain: false }
    : null
}

/** A window an extension in `sess` may see: Orca's main window, or one of its own profile's popouts. */
export function getBrowserExtensionWindow(
  windowId: number,
  sess: Electron.Session
): BrowserExtensionWindowEntry | null {
  const popout = popoutsByWindowId.get(windowId)
  return popout && popout.session !== sess ? null : findWindow(windowId)
}

export function listBrowserExtensionWindows(
  sess: Electron.Session,
  windowTypes?: readonly string[]
): BrowserExtensionWindowEntry[] {
  // Chromium treats an empty windowTypes list as no filter.
  const allowed = {
    normal: !windowTypes?.length || windowTypes.includes('normal'),
    popup: !windowTypes?.length || windowTypes.includes('popup')
  }
  const ids = [getBrowserExtensionMainWindow()?.id, ...popoutsByWindowId.keys()]
  return ids.flatMap((id) => {
    const entry = id === undefined ? null : getBrowserExtensionWindow(id, sess)
    return entry && allowed[entry.type] ? [entry] : []
  })
}

/** The popout whose page is this webContents (its one tab), if any. */
export function getPopoutWindowForWebContents(
  contents: Electron.WebContents
): BrowserWindow | null {
  for (const popout of popoutsByWindowId.values()) {
    if (!popout.window.isDestroyed() && popout.window.webContents === contents) {
      return popout.window
    }
  }
  return null
}

export function listPopoutWindowsInSession(sess: Electron.Session): BrowserWindow[] {
  const sessionPopouts = popoutsBySession.get(sess)
  if (!sessionPopouts) {
    return []
  }
  const windows: BrowserWindow[] = []
  for (const window of sessionPopouts) {
    if (!window.isDestroyed()) {
      windows.push(window)
    }
  }
  return windows
}

/** The most recently focused window `sess` may see; another profile's popouts never count. */
export function getLastFocusedBrowserExtensionWindowId(
  sess: Electron.Session,
  windowTypes?: readonly string[]
): number | null {
  let lastFocused: BrowserWindow | null = null
  let lastOrder = -1
  for (const { window } of listBrowserExtensionWindows(sess, windowTypes)) {
    const order = focusOrderByWindowId.get(window.id) ?? 0
    if (order > lastOrder) {
      lastFocused = window
      lastOrder = order
    }
  }
  return lastFocused?.id ?? null
}

export function describeBrowserExtensionWindow(
  entry: BrowserExtensionWindowEntry,
  tabs?: chrome.tabs.Tab[]
): chrome.windows.Window {
  const { window } = entry
  const bounds = window.getBounds()
  const state = window.isMinimized()
    ? 'minimized'
    : window.isFullScreen()
      ? 'fullscreen'
      : window.isMaximized()
        ? 'maximized'
        : 'normal'
  return {
    id: window.id,
    focused: window.isFocused(),
    top: bounds.y,
    left: bounds.x,
    width: bounds.width,
    height: bounds.height,
    incognito: false,
    type: entry.type,
    state,
    alwaysOnTop: window.isAlwaysOnTop(),
    ...(tabs ? { tabs } : {})
  }
}

/** `whenAppActive`: an agent's window, shown without focus once the user is in Orca. */
export type BrowserExtensionWindowPresentation = 'focused' | 'unfocused' | 'whenAppActive'

/** Focus or reveal per Orca's launch policy; automated (background) runs never take the foreground. */
export function presentBrowserExtensionWindow(
  window: BrowserWindow,
  presentation: BrowserExtensionWindowPresentation
): void {
  if (presentation === 'whenAppActive') {
    showWhenAppActive(window)
    return
  }
  if (presentation === 'focused' && !isBackgroundLaunch()) {
    window.show()
    window.focus()
    return
  }
  showWindowWithoutStealingFocus(window)
}

export type BrowserExtensionPopoutOptions = {
  url: string
  type: 'normal' | 'popup'
  left?: number
  top?: number
  width?: number
  height?: number
  presentation: BrowserExtensionWindowPresentation
  state?: 'normal' | 'minimized' | 'maximized' | 'fullscreen'
}

/** windows.create: a real window in the extension's session, with its own id. */
export function createBrowserExtensionPopout(
  sess: Electron.Session,
  options: BrowserExtensionPopoutOptions
): BrowserWindow {
  const window = new BrowserWindow({
    x: options.left,
    y: options.top,
    width: options.width ?? 420,
    height: options.height ?? 640,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      session: sess,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Why: framed extension pages need Orca's preload (safety: main-window-webview-security.ts).
      nodeIntegrationInSubFrames: true,
      webSecurity: true
    }
  })
  popoutsByWindowId.set(window.id, { window, session: sess, type: options.type })
  let sessionPopouts = popoutsBySession.get(sess)
  if (!sessionPopouts) {
    sessionPopouts = new Set()
    popoutsBySession.set(sess, sessionPopouts)
  }
  sessionPopouts.add(window)
  const windowId = window.id
  watchWindowEvents(window, sess, () => {
    popoutsByWindowId.delete(windowId)
    const popouts = popoutsBySession.get(sess)
    if (popouts) {
      popouts.delete(window)
      if (popouts.size === 0) {
        popoutsBySession.delete(sess)
      }
    }
    syncBrowserExtensionActiveTabs(sess)
    emitBrowserExtensionEvent({ session: sess }, 'windows', 'onRemoved', [windowId])
  })
  syncBrowserExtensionActiveTabs(sess)
  markNativeBrowserPopupWindow(window)
  recordBrowserSessionInput(window.webContents)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Why: the popout gets no Orca guest policies, so it may only move within its extension or to web URLs.
  window.webContents.on('will-navigate', (event, url) => {
    const isWeb = /^https?:/i.test(url) && normalizeBrowserNavigationUrl(url) !== null
    if (!isWeb && !isSameExtensionNavigation(window.webContents.getURL(), url)) {
      event.preventDefault()
    }
  })
  window.once('ready-to-show', () => {
    if (options.state === 'minimized') {
      window.minimize()
      return
    }
    // Why not for an agent: maximize can show the window and fullscreen moves the user to a new Space.
    if (options.presentation !== 'whenAppActive') {
      if (options.state === 'maximized') {
        window.maximize()
      } else if (options.state === 'fullscreen') {
        window.setFullScreen(true)
      }
    }
    presentBrowserExtensionWindow(window, options.presentation)
  })
  window.loadURL(options.url).catch((error: unknown) => {
    console.warn('[browser-extensions] Popout failed to load:', error)
  })
  emitBrowserExtensionEvent({ session: sess }, 'windows', 'onCreated', [
    describeBrowserExtensionWindow({ window, type: options.type, isMain: false })
  ])
  return window
}
