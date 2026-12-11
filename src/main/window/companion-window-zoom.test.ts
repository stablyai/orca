import { ipcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createOrFocusDashboardPopout } from './dashboard-popout-window'
import { createOrFocusWorkspaceSpaceWindow } from './workspace-space-window'
import { openAppWindow } from './app-window-factory'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebContents extends EventEmitter {
    id = 1
    zoomLevel = 0
    session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
    getZoomLevel = (): number => this.zoomLevel
    setZoomLevel = (level: number): void => void (this.zoomLevel = level)
    setWindowOpenHandler = vi.fn()
    setWebRTCIPHandlingPolicy = vi.fn()
    setBackgroundThrottling = vi.fn()
    getURL = (): string => ''
    isDestroyed = (): boolean => false
    send = vi.fn()
  }
  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents()
    isDestroyed = (): boolean => false
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
    setTitle = vi.fn()
    setTitleBarOverlay = vi.fn()
  }
  const fakeIpcMain = new EventEmitter()
  const fakeNativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false })
  return {
    app: { isPackaged: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: fakeIpcMain,
    nativeTheme: fakeNativeTheme,
    powerMonitor: { on: vi.fn(), off: vi.fn() }
  }
})

const nativeSettings: NativeSettingsProjection = {
  getSettings: () => getDefaultSettings(''),
  getUI: getDefaultUIState,
  onSettingsChanged: () => () => {},
  onUIChanged: () => () => {},
  requestCoreWrite: async () => {}
}

const mod = process.platform === 'darwin' ? { meta: true } : { control: true }

function pressKey(window: Electron.BrowserWindow, key: string, code: string): boolean {
  // Mirrors Electron's event: every listener sees the same object, and preventDefault sets defaultPrevented.
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  window.webContents.emit('before-input-event', event, { type: 'keyDown', key, code, ...mod })
  return event.defaultPrevented
}

const opened: Electron.BrowserWindow[] = []

function track(window: Electron.BrowserWindow): Electron.BrowserWindow {
  opened.push(window)
  return window
}

describe('companion window zoom chords', () => {
  afterEach(() => {
    // Both windows are singletons; closing lets the next test open a fresh one.
    for (const window of opened.splice(0)) {
      window.emit('closed')
    }
  })

  it.each([
    ['Space', () => createOrFocusWorkspaceSpaceWindow(nativeSettings)],
    ['dashboard popout', () => createOrFocusDashboardPopout(null)]
  ])('zooms the %s window with Mod+= / Mod+- / Mod+0 and yields other chords', (_name, open) => {
    const window = track(open())
    expect(pressKey(window, '=', 'Equal')).toBe(true)
    expect(pressKey(window, '=', 'Equal')).toBe(true)
    expect(window.webContents.getZoomLevel()).toBe(1)
    expect(pressKey(window, '-', 'Minus')).toBe(true)
    expect(window.webContents.getZoomLevel()).toBe(0.5)
    expect(pressKey(window, '0', 'Digit0')).toBe(true)
    expect(window.webContents.getZoomLevel()).toBe(0)
    expect(pressKey(window, 'k', 'KeyK')).toBe(false)
  })

  it.runIf(process.platform === 'darwin')(
    'keeps Cmd+V as paste in the popout when zoom.in is also bound to it',
    () => {
      const window = track(
        createOrFocusDashboardPopout(null, {
          getKeybindings: () => ({ 'zoom.in': ['Mod+V'] })
        })
      )
      expect(pressKey(window, 'v', 'KeyV')).toBe(true)
      expect(window.webContents.send).toHaveBeenCalledWith('ui:appMenuPaste')
      expect(window.webContents.getZoomLevel()).toBe(0)
    }
  )

  it('keeps deny-all session permissions and before-input-event off full windows while routing wheel zoom', () => {
    const full = track(
      openAppWindow({
        kind: 'workspace',
        html: 'index.html',
        restore: 'none',
        title: () => 'Orca',
        size: { width: 800, height: 600, minWidth: 400, minHeight: 300 },
        nativeSettings
      })
    )
    expect(full.webContents.session.setPermissionRequestHandler).not.toHaveBeenCalled()
    expect(full.webContents.session.setPermissionCheckHandler).not.toHaveBeenCalled()
    expect(full.webContents.listenerCount('before-input-event')).toBe(0)
    expect(pressKey(full, '=', 'Equal')).toBe(false)
    expect(full.webContents.send).not.toHaveBeenCalled()

    const wheelEvent = {
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true
      }
    }
    full.webContents.emit('zoom-changed', wheelEvent, 'in')
    expect(wheelEvent.defaultPrevented).toBe(true)
    expect(full.webContents.send).toHaveBeenCalledWith('terminal:zoom', 'in')
    expect(full.webContents.getZoomLevel()).toBe(0)

    const companion = track(createOrFocusDashboardPopout(null))
    expect(companion.webContents.session.setPermissionCheckHandler).toHaveBeenCalled()
  })

  it('attaches before-input-event zoom routing in a pop-out only while a sandboxed iframe is focused', () => {
    const full = track(
      openAppWindow({
        kind: 'workspace',
        html: 'index.html',
        restore: 'none',
        title: () => 'Orca',
        size: { width: 800, height: 600, minWidth: 400, minHeight: 300 },
        nativeSettings
      })
    )
    expect(full.webContents.listenerCount('before-input-event')).toBe(0)

    // Focus enters a sandboxed iframe (chat visual, HTML preview, or notebook output).
    ipcMain.emit('ui:setSandboxedFrameFocused', { sender: full.webContents }, true)
    expect(full.webContents.listenerCount('before-input-event')).toBe(1)

    expect(pressKey(full, '=', 'Equal')).toBe(true)
    expect(pressKey(full, '-', 'Minus')).toBe(true)
    expect(pressKey(full, '0', 'Digit0')).toBe(true)
    expect(pressKey(full, 'k', 'KeyK')).toBe(false)
    expect(full.webContents.send).toHaveBeenNthCalledWith(1, 'terminal:zoom', 'in')
    expect(full.webContents.send).toHaveBeenNthCalledWith(2, 'terminal:zoom', 'out')
    expect(full.webContents.send).toHaveBeenNthCalledWith(3, 'terminal:zoom', 'reset')
    expect(full.webContents.send).toHaveBeenCalledTimes(3)

    // Focus returns to the outer Orca renderer: main drops the before-input-event listener.
    ipcMain.emit('ui:setSandboxedFrameFocused', { sender: full.webContents }, false)
    expect(full.webContents.listenerCount('before-input-event')).toBe(0)
    expect(pressKey(full, '=', 'Equal')).toBe(false)
  })
})
