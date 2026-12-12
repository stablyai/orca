import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import { zoomLevelToPercent } from '../../shared/app-lifecycle/windows/ui-zoom-level'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createOrFocusDashboardPopout } from './dashboard-popout-window'
import { createOrFocusWorkspaceSpaceWindow } from './workspace-space-window'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebContents extends EventEmitter {
    zoomLevel = 0
    session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
    getZoomLevel = (): number => this.zoomLevel
    setZoomLevel = (level: number): void => void (this.zoomLevel = level)
    setWindowOpenHandler = vi.fn()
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
  }
  return {
    app: { isPackaged: true, on: vi.fn(), removeListener: vi.fn() },
    BrowserWindow: FakeBrowserWindow,
    nativeTheme: { shouldUseDarkColors: false }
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
    expect(zoomLevelToPercent(window.webContents.getZoomLevel())).toBe(125)
    expect(pressKey(window, '-', 'Minus')).toBe(true)
    expect(zoomLevelToPercent(window.webContents.getZoomLevel())).toBe(110)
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
})
