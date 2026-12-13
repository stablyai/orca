// The Bot Dock: a slim, non-focusable strip of bots at a screen edge that stays above other apps.
// Hovering it widens its card inward to name each bot and opens what a waiting bot asks. On macOS and
// Windows the window always has room for that and lets clicks outside the card through to the app
// behind it, so the card changes at once in CSS; Linux can't pass clicks through while still seeing
// the pointer, so there the window itself grows. It never takes focus, and a background launch never
// shows it.
import { app, BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import {
  BOT_DOCK_COLLAPSED_WIDTH,
  BOT_DOCK_EXPANDED_WIDTH,
  botDockCollapsedHeight,
  type BotDockPictures,
  type BotDockSide,
  type BotDockSnapshot
} from '../../shared/bots/bot-dock-snapshot'
import { isCurrentLinuxWaylandSession } from '../startup/linux-display/current-linux-wayland-session'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

const BOT_DOCK_PARTITION = 'orca-bot-dock'
/** `setIgnoreMouseEvents`'s `forward` is macOS and Windows only. */
const RESIZES_ON_HOVER = process.platform === 'linux'
const EDGE_GAP = 6
/** The dock leaves the top and bottom of the screen free; more bots scroll inside it. */
const MAX_HEIGHT_SHARE = 0.8

let dockWindow: BrowserWindow | null = null
let side: BotDockSide = 'right'
let botCount = 0
let expanded = false
// Set from a quit's start, even before a dock exists, until the quit is called off.
let hiddenForQuit = false
let detach: (() => void) | null = null
// Replayed to a dock that (re)loads; forgotten when the dock is closed, so a new one never shows an old list.
let lastSnapshot: BotDockSnapshot | null = null
let lastPictures: BotDockPictures | null = null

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
  return !isCurrentLinuxWaylandSession()
}

/** Centered on the primary display's free area, against the chosen edge. On macOS and Windows the
 *  window always has room for the card to widen and for a question to open under a bot, and lets
 *  clicks through outside the card; on Linux it is as small as the card until the pointer is on it. */
function dockBounds(): Rectangle {
  const area = screen.getPrimaryDisplay().workArea
  const roomy = !RESIZES_ON_HOVER || expanded
  const width = roomy ? BOT_DOCK_EXPANDED_WIDTH : BOT_DOCK_COLLAPSED_WIDTH
  const tallest = Math.round(area.height * MAX_HEIGHT_SHARE)
  const height = roomy ? tallest : Math.min(tallest, botDockCollapsedHeight(botCount))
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
  const loading =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/dock.html`)
      : window.loadFile(desktopRendererHtmlPath('dock.html'))
  // A dock whose page never loaded is let go, so the next open makes a new one instead of reusing it.
  loading.catch((error: unknown) => {
    if (dockWindow === window) {
      console.warn('[bot-dock] the dock page failed to load', error)
      destroyDock()
    }
  })
}

/** Never on an automated launch: an always-on-top panel would sit over the user's apps. */
function present(window: BrowserWindow): void {
  if (!window.isDestroyed() && !isBackgroundLaunch()) {
    showWindowWithoutStealingFocus(window)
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
  // skipTransformProcessType: left false, Electron re-shows the macOS Dock and schedules Orca's own
  // activation a moment later, which would take focus from whatever app the owner moved to.
  window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true })
  if (!RESIZES_ON_HOVER) {
    // Clicks pass through until the pointer is on the card; `forward` still lets the card see it come.
    window.setIgnoreMouseEvents(true, { forward: true })
  }
  window.once('ready-to-show', () => {
    if (!hiddenForQuit) {
      present(window)
    }
  })
  const onDisplaysChanged = (): void => place()
  screen.on('display-metrics-changed', onDisplaysChanged)
  screen.on('display-added', onDisplaysChanged)
  screen.on('display-removed', onDisplaysChanged)
  detach = () => {
    screen.removeListener('display-metrics-changed', onDisplaysChanged)
    screen.removeListener('display-added', onDisplaysChanged)
    screen.removeListener('display-removed', onDisplaysChanged)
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

// A quit can still be called off, so the dock only hides for it. Heard for the app's whole life, so a
// dock opened while a quit is pending stays hidden too; see showBotDockAfterQuitCalledOff.
app.on('before-quit', (event) => {
  if (event.defaultPrevented) {
    return
  }
  hiddenForQuit = true
  const window = getBotDockWindow()
  if (window?.isVisible()) {
    window.hide()
  }
})

/** The main window called off the quit the dock hid for. */
export function showBotDockAfterQuitCalledOff(): void {
  const window = getBotDockWindow()
  if (hiddenForQuit) {
    hiddenForQuit = false
    if (window) {
      present(window)
    }
  }
}

export function openBotDock(nextSide: BotDockSide): void {
  side = nextSide
  if (getBotDockWindow()) {
    place()
    return
  }
  expanded = false
  dockWindow = createDock()
}

export function setBotDockSide(nextSide: BotDockSide): void {
  side = nextSide
  place()
}

/** The main window's feed: its bots, whose count sets the dock's height. */
export function publishBotDockSnapshot(snapshot: BotDockSnapshot): void {
  lastSnapshot = snapshot
  if (snapshot.bots.length !== botCount) {
    botCount = snapshot.bots.length
    place()
  }
  getBotDockWindow()?.webContents.send('botDock:snapshot', snapshot)
}

export function publishBotDockPictures(pictures: BotDockPictures): void {
  lastPictures = pictures
  getBotDockWindow()?.webContents.send('botDock:pictures', pictures)
}

export function replayBotDockFeed(sender: WebContents): void {
  if (lastSnapshot) {
    sender.send('botDock:snapshot', lastSnapshot)
  }
  if (lastPictures) {
    sender.send('botDock:pictures', lastPictures)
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

/** Puts the dock away and forgets its feed: turned off, or its main window closed. */
export function closeBotDock(): void {
  lastSnapshot = null
  lastPictures = null
  botCount = 0
  destroyDock()
}

/** Hides, then destroys: macOS ends the whole process when a visible transparent panel is destroyed. */
function destroyDock(): void {
  const window = dockWindow
  dockWindow = null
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
