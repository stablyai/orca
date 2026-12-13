// The Bot Dock: a slim, non-focusable strip of bots at a screen edge that stays above other apps.
// Hovering it widens its card inward to name each bot. On macOS and Windows the window is as wide as
// the widened card and lets clicks outside the card through to the app behind it, so the card can
// widen at once in CSS; Linux can't pass clicks through while still seeing the pointer, so there the
// window itself widens. It never takes focus, and a background launch never shows it.
import { app, BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import {
  BOT_DOCK_COLLAPSED_WIDTH,
  BOT_DOCK_EXPANDED_WIDTH,
  type BotDockSide
} from '../../shared/bots/bot-dock-snapshot'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import { showWindowWithoutStealingFocus } from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

const BOT_DOCK_PARTITION = 'orca-bot-dock'
/** `setIgnoreMouseEvents`'s `forward` is macOS and Windows only. */
const RESIZES_ON_HOVER = process.platform === 'linux'
/** A 32px picture and the 8px gap under it; the last picture has no gap. */
const SLOT_HEIGHT = 40
const ROW_GAP = 8
/** The card's 9px padding and 1px border on each side. */
const PADDING = 10
const EDGE_GAP = 6
/** The dock leaves the top and bottom of the screen free; more bots scroll inside it. */
const MAX_HEIGHT_SHARE = 0.8
/** Electron says nothing when a quit is called off: one still running after this long was. */
const QUIT_CALLED_OFF_MS = 5000

let dockWindow: BrowserWindow | null = null
let side: BotDockSide = 'right'
let botCount = 0
let expanded = false
let hiddenForQuit = false
let detach: (() => void) | null = null
let quitTimer: ReturnType<typeof setTimeout> | null = null

export function getBotDockWindow(): BrowserWindow | null {
  return dockWindow && !dockWindow.isDestroyed() && !dockWindow.webContents.isDestroyed()
    ? dockWindow
    : null
}

export function isBotDockRenderer(sender: WebContents): boolean {
  return getBotDockWindow()?.webContents === sender
}

/** Wayland gives no app a say in where its windows go, so the dock can't keep to an edge there. */
export function isBotDockSupported(): boolean {
  return !(
    process.platform === 'linux' &&
    process.env.XDG_SESSION_TYPE === 'wayland' &&
    app.commandLine.getSwitchValue('ozone-platform') !== 'x11'
  )
}

/** Centered on the primary display's free area, against the chosen edge. */
function dockBounds(): Rectangle {
  const area = screen.getPrimaryDisplay().workArea
  const width = RESIZES_ON_HOVER && !expanded ? BOT_DOCK_COLLAPSED_WIDTH : BOT_DOCK_EXPANDED_WIDTH
  const height = Math.min(
    Math.round(area.height * MAX_HEIGHT_SHARE),
    PADDING * 2 + Math.max(1, botCount) * SLOT_HEIGHT - ROW_GAP
  )
  return {
    x: side === 'left' ? area.x + EDGE_GAP : area.x + area.width - EDGE_GAP - width,
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height
  }
}

function place(): void {
  getBotDockWindow()?.setBounds(dockBounds())
}

function loadDock(window: BrowserWindow): void {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/dock.html`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('dock.html'))
  }
}

function createDock(): BrowserWindow {
  const window = new BrowserWindow({
    ...dockBounds(),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // A click on a bot opens it without first taking focus from the app in front.
    focusable: false,
    acceptFirstMouse: true,
    skipTaskbar: true,
    // A panel on macOS and a tool window on Windows stay out of window switchers.
    ...(process.platform === 'darwin'
      ? { type: 'panel' }
      : process.platform === 'win32'
        ? { type: 'toolbar' }
        : {}),
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      partition: BOT_DOCK_PARTITION,
      webviewTag: false,
      additionalArguments: sharedPreloadWindowArguments()
    }
  })
  installPrivilegedWindowNavigationPolicy(window.webContents)
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false)
  )
  window.webContents.session.setPermissionCheckHandler(() => false)
  window.setAlwaysOnTop(true, 'floating')
  // Without visibleOnFullScreen: that option turns Orca into an accessory app on macOS, which drops
  // its Dock tile and its place in Cmd+Tab. The dock follows Spaces but not full-screen apps.
  window.setVisibleOnAllWorkspaces(true)
  if (!RESIZES_ON_HOVER) {
    // Clicks pass through until the pointer is on the card; `forward` still lets the card see it come.
    window.setIgnoreMouseEvents(true, { forward: true })
  }
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) {
      showWindowWithoutStealingFocus(window)
    }
  })
  const onDisplaysChanged = (): void => place()
  // A quit can still be called off, so the dock only hides for it and comes back if the app stays.
  const onBeforeQuit = (): void => {
    if (window.isDestroyed() || !window.isVisible()) {
      return
    }
    hiddenForQuit = true
    window.hide()
    clearQuitTimer()
    quitTimer = setTimeout(() => {
      quitTimer = null
      showAfterQuitCalledOff()
    }, QUIT_CALLED_OFF_MS)
  }
  screen.on('display-metrics-changed', onDisplaysChanged)
  screen.on('display-added', onDisplaysChanged)
  screen.on('display-removed', onDisplaysChanged)
  app.on('before-quit', onBeforeQuit)
  detach = () => {
    screen.removeListener('display-metrics-changed', onDisplaysChanged)
    screen.removeListener('display-added', onDisplaysChanged)
    screen.removeListener('display-removed', onDisplaysChanged)
    app.removeListener('before-quit', onBeforeQuit)
  }
  window.on('closed', () => {
    if (dockWindow === window) {
      dockWindow = null
      detach?.()
      detach = null
    }
  })
  loadDock(window)
  return window
}

function clearQuitTimer(): void {
  if (quitTimer) {
    clearTimeout(quitTimer)
    quitTimer = null
  }
}

function showAfterQuitCalledOff(): void {
  const window = getBotDockWindow()
  if (hiddenForQuit && window) {
    hiddenForQuit = false
    showWindowWithoutStealingFocus(window)
  }
}

export function openBotDock(nextSide: BotDockSide): void {
  side = nextSide
  if (getBotDockWindow()) {
    place()
    return
  }
  expanded = false
  hiddenForQuit = false
  dockWindow = createDock()
}

export function setBotDockSide(nextSide: BotDockSide): void {
  side = nextSide
  place()
}

/** The bots it lists set its height; a feed after a quit shows the quit was called off. */
export function setBotDockBotCount(count: number): void {
  clearQuitTimer()
  showAfterQuitCalledOff()
  if (count !== botCount) {
    botCount = count
    place()
  }
}

/** The pointer is on the dock's card: it takes clicks, and on Linux its window widens. */
export function setBotDockExpanded(next: boolean): void {
  if (next === expanded) {
    return
  }
  expanded = next
  if (RESIZES_ON_HOVER) {
    place()
    return
  }
  getBotDockWindow()?.setIgnoreMouseEvents(!next, { forward: true })
}

/** Hides, then destroys: macOS ends the whole process when a visible transparent panel is destroyed. */
export function closeBotDock(): void {
  const window = dockWindow
  dockWindow = null
  clearQuitTimer()
  detach?.()
  detach = null
  if (!window || window.isDestroyed()) {
    return
  }
  if (window.isVisible()) {
    window.hide()
  }
  window.destroy()
}
