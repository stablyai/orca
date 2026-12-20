import { app, BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from '../window/desktop-bundle-paths'
import { installPrivilegedWindowNavigationPolicy } from '../window/security/privileged-window-navigation'
import { windowMaterialOptions } from '../window/presentation/window-material-options'
import { sendToAllFullWindows } from '../window/app-window-routing'
import type { TrayAgentPanelSource } from './tray-agent-panel-source'
import type {
  TrayAgentPanelMenuAction,
  TrayAgentPanelState
} from '../../shared/tray-agent-panel/tray-agent-panel-ipc'
import { EMPTY_TRAY_AGENT_PANEL_SNAPSHOT } from '../../shared/tray-agent-panel/tray-agent-panel-snapshot'

const PANEL_WIDTH = 360
// The first paint uses this until the renderer reports its content height.
const INITIAL_HEIGHT = 320
const MIN_HEIGHT = 120
// The list scrolls inside the panel past this share of the screen.
const MAX_SCREEN_SHARE = 0.8
// macOS menus sit flush under the menu bar; Windows flyouts float above the taskbar.
const ICON_GAP = process.platform === 'darwin' ? 1 : 8
// A blur that hid the panel lands just before the icon click that would reopen it.
const REOPEN_GUARD_MS = 250

export type TrayAgentPanelHost = {
  source: TrayAgentPanelSource | null
  readMenu: () => TrayAgentPanelState['menu']
  runMenuAction: (action: TrayAgentPanelMenuAction) => void
  /** Reveal the main window, recreating it when closed. */
  showMainWindow: () => void
  /** The user setting; read when the icon is created, which decides its click behavior. */
  isEnabled: () => boolean
}

let host: TrayAgentPanelHost = {
  source: null,
  readMenu: () => [],
  runMenuAction: () => {},
  showMainWindow: () => {},
  isEnabled: () => false
}

export function trayAgentPanelEnabled(): boolean {
  return host.isEnabled()
}

export function readTrayAgentPanelHost(): TrayAgentPanelHost {
  return host
}
let panel: BrowserWindow | null = null
let anchor: Rectangle | null = null
let contentHeight = INITIAL_HEIGHT
let lastHiddenAt = 0
let stopStreaming: (() => void) | null = null
let state: TrayAgentPanelState = { snapshot: EMPTY_TRAY_AGENT_PANEL_SNAPSHOT, menu: [] }

export function configureTrayAgentPanel(next: Partial<TrayAgentPanelHost>): void {
  host = { ...host, ...next }
}

export function isTrayAgentPanelRenderer(sender: WebContents): boolean {
  return Boolean(panel && !panel.isDestroyed() && panel.webContents === sender)
}

export function isTrayAgentPanelOpen(): boolean {
  return Boolean(panel && !panel.isDestroyed() && panel.isVisible())
}

export function readTrayAgentPanelState(): TrayAgentPanelState {
  return state
}

function panelBounds(): Rectangle {
  const target = anchor ?? { x: 0, y: 0, width: 0, height: 0 }
  const { workArea } = screen.getDisplayMatching(target)
  const height = Math.round(
    Math.min(Math.max(contentHeight, MIN_HEIGHT), workArea.height * MAX_SCREEN_SHARE)
  )
  // Native status-item menus open at the icon's left edge; near the screen edge they shift inward.
  const x = Math.min(
    Math.max(Math.round(target.x), workArea.x),
    workArea.x + workArea.width - PANEL_WIDTH
  )
  // macOS: the icon sits in the top menu bar, so open below; Windows: taskbar at the bottom, open above.
  const below = target.y + target.height + ICON_GAP
  const y = below + height <= workArea.y + workArea.height ? below : target.y - ICON_GAP - height
  return { x, y: Math.max(y, workArea.y), width: PANEL_WIDTH, height }
}

function publish(): void {
  if (panel && !panel.isDestroyed()) {
    panel.webContents.send('trayPanel:state', state)
  }
}

// The main window computes unread verdicts only while told the panel is open; they cost a list build per update.
function broadcastOpen(open: boolean): void {
  sendToAllFullWindows('trayPanel:openChanged', open)
}

function startStreaming(): void {
  stopStreaming?.()
  broadcastOpen(true)
  state = { ...state, menu: host.readMenu() }
  publish()
  stopStreaming =
    host.source?.watch((snapshot) => {
      state = { ...state, snapshot }
      publish()
    }) ?? null
}

function hidePanel(): void {
  if (!panel?.isVisible()) {
    return
  }
  lastHiddenAt = Date.now()
  stopStreaming?.()
  stopStreaming = null
  broadcastOpen(false)
  panel.hide()
}

function loadPanel(window: BrowserWindow): void {
  // Match the main window: dev server entry versus packaged emitted HTML.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/tray-panel.html`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('tray-panel.html'))
  }
}

function createPanel(): BrowserWindow {
  const window = new BrowserWindow({
    width: PANEL_WIDTH,
    height: INITIAL_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // macOS: the popover material is the translucent blur native menus use; Windows keeps acrylic.
    ...(process.platform === 'darwin'
      ? {
          type: 'panel' as const,
          backgroundColor: '#00000000',
          vibrancy: 'popover' as const,
          visualEffectState: 'active' as const
        }
      : windowMaterialOptions('blur', process.platform, '#171717')),
    webPreferences: { preload: desktopPreloadPath(), sandbox: true, webviewTag: false }
  })
  installPrivilegedWindowNavigationPolicy(window.webContents)
  window.on('blur', hidePanel)
  window.on('closed', () => {
    stopStreaming?.()
    stopStreaming = null
    panel = null
  })
  loadPanel(window)
  return window
}

/** Toggle the panel next to the tray icon bounds. */
export function toggleTrayAgentPanel(iconBounds: Rectangle): void {
  if (panel?.isVisible()) {
    hidePanel()
    return
  }
  if (Date.now() - lastHiddenAt < REOPEN_GUARD_MS) {
    return
  }
  anchor = iconBounds
  panel ??= createPanel()
  panel.setBounds(panelBounds())
  startStreaming()
  panel.show()
  panel.focus()
}

export function closeTrayAgentPanel(): void {
  hidePanel()
}

/** The renderer measures its content; the window follows, capped so long lists scroll. */
export function resizeTrayAgentPanel(height: number): void {
  if (!Number.isFinite(height) || height <= 0) {
    return
  }
  contentHeight = Math.ceil(height)
  if (panel?.isVisible()) {
    panel.setBounds(panelBounds())
  }
}

export function destroyTrayAgentPanel(): void {
  stopStreaming?.()
  stopStreaming = null
  if (panel && !panel.isDestroyed()) {
    panel.destroy()
  }
  panel = null
}
