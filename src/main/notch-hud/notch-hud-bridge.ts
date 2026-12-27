import { app, ipcMain, type IpcMainEvent } from 'electron'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { NotchHudAction, NotchHudState } from '#shared/notch-hud/notch-hud-types'
import type { Store } from '../persistence/loading-store/store'
import { mainWindow } from '../window/app-window-registry'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'

const ACTION_LINE_LIMIT = 8 * 1024
const STATE_LINE_LIMIT = 1024 * 1024

type NotchHudStore = Pick<Store, 'getSettings' | 'onSettingsChanged'>

/** The helper binary: a dev build beside the source, or Contents/MacOS in a packaged app. */
function notchHudExecutable(): string {
  const path = app.isPackaged
    ? join(dirname(process.execPath), 'orca-notch-hud')
    : (process.env.ORCA_DEV_NOTCH_HUD_EXECUTABLE ??
      join(app.getAppPath(), 'native/notch-hud-macos/.build/release/orca-notch-hud'))
  return path
}

/** The icon directories the helper loads by agent id (colon-separated, as its --icons flag wants). */
function notchHudIcons(): string {
  // Put mac-icons first so custom crisp vector glyphs (orca, codex, claude, copilot) take precedence.
  if (app.isPackaged) {
    return [
      join(process.resourcesPath, 'notch-hud', 'mac-icons'),
      join(process.resourcesPath, 'notch-hud', 'icons')
    ].join(':')
  }
  return [
    join(app.getAppPath(), 'native/notch-hud-macos/icons'),
    join(app.getAppPath(), 'src/shared/agent-icons')
  ].join(':')
}

/** One nil-returning parse for the helper's line-delimited output. */
function parseNotchHudAction(line: string): NotchHudAction | null {
  if (!line || line.length > ACTION_LINE_LIMIT) {
    return null
  }
  try {
    const value: unknown = JSON.parse(line)
    if (!value || typeof value !== 'object') {
      return null
    }
    if (!('type' in value) || !('action' in value)) {
      return null
    }
    const message = value
    if (
      message.type !== 'action' ||
      (message.action !== 'open' &&
        message.action !== 'open-session' &&
        message.action !== 'open-settings' &&
        message.action !== 'open-usage')
    ) {
      return null
    }
    return {
      type: 'action',
      action: message.action,
      ...('id' in message && typeof message.id === 'string' ? { id: message.id } : {})
    }
  } catch {
    return null
  }
}

function isNotchHudState(value: unknown): value is NotchHudState {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (
    !('type' in value) ||
    !('language' in value) ||
    !('sessions' in value) ||
    !('usage' in value)
  ) {
    return false
  }
  const state = value
  return (
    state.type === 'state' &&
    typeof state.language === 'string' &&
    Array.isArray(state.sessions) &&
    Array.isArray(state.usage)
  )
}

/** Owns the native helper and keeps at most the latest state it should show. */
class NotchHudProcess {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready = false
  private lastState: NotchHudState | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = true
  private outputBuffer = ''

  constructor(
    private readonly executable: string,
    private readonly icons: string,
    private readonly onAction: (action: NotchHudAction) => void
  ) {}

  publish(state: NotchHudState): void {
    this.lastState = state
    this.stopped = false
    if (!this.child && !this.restartTimer) {
      this.start()
    }
    this.writeState()
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    this.child = null
    this.ready = false
    this.outputBuffer = ''
    if (child) {
      try {
        child.stdin.end()
      } catch {
        // The helper already went away.
      }
    }
  }

  private start(): void {
    this.ready = false
    this.outputBuffer = ''
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnProcess({
        program: this.executable,
        args: ['--icons', this.icons],
        stdio: 'pipe'
      })
    } catch (error) {
      console.warn('[notch-hud] helper could not start', error)
      this.scheduleRestart()
      return
    }
    this.child = child
    child.stderr.on('data', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.read(child, chunk))
    child.once('exit', () => {
      if (this.child !== child) {
        return
      }
      this.child = null
      this.ready = false
      this.outputBuffer = ''
      if (!this.stopped) {
        this.scheduleRestart()
      }
    })
    child.once('error', () => {
      if (this.child === child) {
        this.child = null
        this.ready = false
        if (!this.stopped) {
          this.scheduleRestart()
        }
      }
    })
  }

  private read(child: ChildProcessWithoutNullStreams, chunk: string): void {
    if (this.child !== child) {
      return
    }
    this.outputBuffer += chunk
    // A malformed flood must not retain memory; keep the tail.
    if (this.outputBuffer.length > STATE_LINE_LIMIT) {
      this.outputBuffer = this.outputBuffer.slice(-ACTION_LINE_LIMIT)
    }
    let newline = this.outputBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.outputBuffer.slice(0, newline).trim()
      this.outputBuffer = this.outputBuffer.slice(newline + 1)
      if (line === '{"type":"ready"}') {
        this.ready = true
        this.writeState()
      } else {
        const action = parseNotchHudAction(line)
        if (action) {
          this.onAction(action)
        }
      }
      newline = this.outputBuffer.indexOf('\n')
    }
  }

  private writeState(): void {
    const child = this.child
    if (!child || !this.ready || this.stopped) {
      return
    }
    const state = this.lastState
    if (!state) {
      return
    }
    try {
      child.stdin.write(`${JSON.stringify(state)}\n`)
    } catch {
      // The exit handler starts the replacement.
    }
  }

  private scheduleRestart(): void {
    if (this.stopped || this.restartTimer) {
      return
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (!this.stopped && !this.child) {
        this.start()
      }
    }, 1_000)
  }
}

/**
 * The MacBook notch HUD: renderer state goes to a native helper; its actions come back to the
 * main window. Nothing here runs on another platform, in serve mode, or with the setting off.
 */
export async function installNotchHudBridge(
  store: NotchHudStore,
  showMainWindow: () => void
): Promise<void> {
  if (process.platform !== 'darwin' || isBackgroundLaunch()) {
    return
  }
  const executable = notchHudExecutable()
  try {
    await access(executable)
  } catch {
    console.warn(
      '[notch-hud] helper binary missing; run pnpm run build:notch-hud-macos to enable the HUD'
    )
    return
  }

  const hud = new NotchHudProcess(executable, notchHudIcons(), (action) => {
    showMainWindow()
    if (action.action === 'open') {
      return
    }
    const deliver = (): void => {
      const window = mainWindow()
      if (window && !window.webContents.isDestroyed()) {
        window.webContents.send('notchHud:action', action)
      }
    }
    deliver()
    // The first open may be creating the main window; deliver after its renderer loads too.
    const window = mainWindow()
    if (window?.webContents.isLoading()) {
      window.webContents.once('did-finish-load', deliver)
    }
  })

  let latestState: NotchHudState | null = null
  let enabled = store.getSettings().showNotchHud !== false
  const setEnabled = (value: boolean): void => {
    if (enabled === value) {
      return
    }
    enabled = value
    if (!enabled) {
      hud.stop()
      return
    }
    if (latestState) {
      hud.publish(latestState)
    }
  }

  ipcMain.on('notchHud:publish', (event: IpcMainEvent, state: unknown) => {
    const window = mainWindow()
    if (!window || event.sender !== window.webContents || !isNotchHudState(state)) {
      return
    }
    latestState = state
    if (!enabled) {
      return
    }
    hud.publish(state)
  })

  store.onSettingsChanged((updates, settings) => {
    if ('showNotchHud' in updates) {
      setEnabled(settings.showNotchHud !== false)
    }
  })

  app.once('will-quit', () => hud.stop())
}
