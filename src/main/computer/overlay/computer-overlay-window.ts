import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import type { ComputerBatchRect } from '#shared/computer/computer-batch-types'
import {
  COMPUTER_OVERLAY_ACTION_CHANNEL,
  COMPUTER_OVERLAY_STATE_CHANNEL,
  IDLE_COMPUTER_OVERLAY_STATE,
  type ComputerOverlayAction,
  type ComputerOverlayState
} from '#shared/computer/computer-overlay-types'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { desktopRendererHtmlPath } from '../../window/desktop-bundle-paths'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'

const OVERLAY_HTML = 'computer-overlay.html'

/** One click-through window over the display being worked on. It never takes focus. */
export class ComputerOverlayWindow {
  private window: BrowserWindow | null = null
  private state: ComputerOverlayState = IDLE_COMPUTER_OVERLAY_STATE
  private area: ComputerBatchRect = { x: 0, y: 0, width: 0, height: 0 }

  constructor(private readonly onAction: (action: ComputerOverlayAction) => void) {
    ipcMain.on(COMPUTER_OVERLAY_ACTION_CHANNEL, (event, action: ComputerOverlayAction) => {
      // Why: only the overlay's own page may stop a batch or approve an app.
      if (!this.window || event.sender !== this.window.webContents) {
        return
      }
      if (action?.type === 'ready') {
        this.push()
      } else if (action?.type === 'interactive') {
        this.window.setIgnoreMouseEvents(action.value !== true, { forward: true })
      } else if (action?.type === 'stop' || action?.type === 'approval') {
        this.onAction(action)
      }
    })
  }

  getArea(): ComputerBatchRect {
    return this.area
  }

  /** Whether a person can see the overlay. An agent-launched app keeps every window off screen. */
  canShow(): boolean {
    return !isBackgroundLaunch()
  }

  /** Moves the overlay to the display holding `target`; the primary display when there is none. */
  cover(target: ComputerBatchRect | undefined): void {
    const display = target ? screen.getDisplayMatching(target) : screen.getPrimaryDisplay()
    this.area = display.bounds
    const window = this.ensureWindow()
    const current = window.getBounds()
    if (
      current.x !== this.area.x ||
      current.y !== this.area.y ||
      current.width !== this.area.width ||
      current.height !== this.area.height
    ) {
      window.setBounds(this.area)
    }
  }

  setState(state: ComputerOverlayState): void {
    this.state = state
    const window = this.ensureWindow()
    if (state.phase === 'idle') {
      window.setIgnoreMouseEvents(true, { forward: true })
      window.hide()
    } else if (this.canShow() && !window.isVisible()) {
      window.showInactive()
    }
    this.push()
  }

  private push(): void {
    const contents = this.window?.webContents
    if (contents && !contents.isDestroyed() && !contents.isLoadingMainFrame()) {
      contents.send(COMPUTER_OVERLAY_STATE_CHANNEL, this.state)
    }
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) {
      return this.window
    }
    const window = new BrowserWindow({
      ...this.area,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Why: clicking Stop must not take the keyboard away from the app the user is in.
      focusable: false,
      alwaysOnTop: true,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      webPreferences: {
        preload: join(resolveMainBundleDir(__dirname), 'computer-overlay-preload.js'),
        sandbox: true,
        contextIsolation: true
      }
    })
    window.setAlwaysOnTop(true, 'screen-saver')
    // Why: without the skip flag macOS turns Orca into an accessory app for a moment and hides its Dock icon.
    window.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true })
    window.setIgnoreMouseEvents(true, { forward: true })
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    // Why: a state pushed while the page was still loading is dropped, and a waiting question sends no later one.
    window.webContents.on('did-finish-load', () => this.push())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.on('closed', () => {
      if (this.window === window) {
        this.window = null
      }
    })
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${OVERLAY_HTML}`)
    } else {
      void window.loadFile(desktopRendererHtmlPath(OVERLAY_HTML))
    }
    this.window = window
    return window
  }
}
