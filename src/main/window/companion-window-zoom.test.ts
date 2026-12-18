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
    isFocused = (): boolean => false
    isVisible = (): boolean => true
    isMinimized = (): boolean => false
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

function pressKey(
  window: Electron.BrowserWindow,
  key: string,
  code: string,
  options: {
    shift?: boolean
    meta?: boolean
    control?: boolean
    isAutoRepeat?: boolean
    isComposing?: boolean
  } = {}
): boolean {
  const event = new Event('before-input-event', { cancelable: true })
  const input = { type: 'keyDown', key, code, ...mod, ...options }
  window.webContents.emit('before-input-event', event, input)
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

  it('only combines Shift taps while the same sandboxed frame keeps focus', () => {
    const full = track(
      openAppWindow({
        kind: 'workspace',
        html: 'index.html',
        restore: 'none',
        title: () => 'Orca',
        size: { width: 800, height: 600, minWidth: 400, minHeight: 300 },
        nativeSettings,
        getKeybindings: () => ({ 'worktree.palette': ['DoubleTap+Shift'] })
      })
    )
    const contents = full.webContents
    const focusFrame = (focused: boolean): void => {
      ipcMain.emit('ui:setSandboxedFrameFocused', { sender: contents }, focused)
    }
    const tapShift = (): boolean => {
      const down = new Event('before-input-event', { cancelable: true })
      const up = new Event('before-input-event', { cancelable: true })
      const shift = { key: 'Shift', code: 'ShiftLeft' }
      contents.emit('before-input-event', down, { ...shift, type: 'keyDown', shift: true })
      contents.emit('before-input-event', up, { ...shift, type: 'keyUp', shift: false })
      expect(up.defaultPrevented).toBe(false)
      return down.defaultPrevented
    }

    expect(contents.listenerCount('before-input-event')).toBe(0)
    focusFrame(true)
    expect(tapShift()).toBe(false)
    full.emit('blur')
    expect(tapShift()).toBe(false)
    focusFrame(false)
    expect(contents.listenerCount('before-input-event')).toBe(0)
    focusFrame(true)
    expect(tapShift()).toBe(false)
    contents.emit('render-process-gone')
    expect(contents.listenerCount('before-input-event')).toBe(0)
    focusFrame(true)
    expect(tapShift()).toBe(false)
    expect(pressKey(full, 'k', 'KeyK', { isComposing: true })).toBe(false)
    expect(tapShift()).toBe(false)
    expect(contents.send).not.toHaveBeenCalledWith('ui:toggleWorktreePalette')
    expect(tapShift()).toBe(true)
    expect(contents.send).toHaveBeenCalledWith('ui:toggleWorktreePalette')
    focusFrame(false)
    expect(contents.listenerCount('before-input-event')).toBe(0)
  })

  it('routes zoom and main-intercepted shortcuts only while a sandboxed iframe is focused', () => {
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
    expect(full.webContents.send).toHaveBeenNthCalledWith(1, 'terminal:zoom', 'in')
    expect(full.webContents.send).toHaveBeenNthCalledWith(2, 'terminal:zoom', 'out')
    expect(full.webContents.send).toHaveBeenNthCalledWith(3, 'terminal:zoom', 'reset')
    expect(full.webContents.send).toHaveBeenCalledTimes(3)

    expect(pressKey(full, 'k', 'KeyK')).toBe(true)
    expect(full.webContents.send).toHaveBeenNthCalledWith(4, 'ui:toggleWorktreePalette')
    expect(pressKey(full, 'p', 'KeyP')).toBe(true)
    expect(full.webContents.send).toHaveBeenNthCalledWith(5, 'ui:toggleQuickOpen')
    // Settings has a default chord only on macOS; Ctrl+, stays with terminal apps elsewhere.
    const settingsBound = process.platform === 'darwin'
    expect(pressKey(full, ',', 'Comma')).toBe(settingsBound)
    if (settingsBound) {
      expect(full.webContents.send).toHaveBeenNthCalledWith(6, 'ui:openSettings')
    }
    // Same policy as the main window: a held Go to File is swallowed, not re-toggled.
    expect(pressKey(full, 'p', 'KeyP', { isAutoRepeat: true })).toBe(true)
    expect(pressKey(full, 'k', 'KeyK', { isComposing: true })).toBe(false)
    // Force reload stays with the page.
    expect(pressKey(full, 'r', 'KeyR', { shift: true })).toBe(false)
    // Held recent-tab switcher stays with the frame, as in the main window.
    expect(pressKey(full, 'Tab', 'Tab', { meta: false, control: true })).toBe(false)
    expect(full.webContents.send).toHaveBeenCalledTimes(settingsBound ? 6 : 5)

    // Focus returns to the outer Orca renderer: main drops the before-input-event listener.
    ipcMain.emit('ui:setSandboxedFrameFocused', { sender: full.webContents }, false)
    expect(full.webContents.listenerCount('before-input-event')).toBe(0)
    expect(pressKey(full, '=', 'Equal')).toBe(false)
    expect(pressKey(full, 'k', 'KeyK')).toBe(false)
  })

  it('dispatches Auto DoubleTap+Shift dictation while a sandboxed iframe is focused in a secondary full window', () => {
    const autoVoiceSettings: NativeSettingsProjection = {
      ...nativeSettings,
      getSettings: () => {
        const defaults = getDefaultSettings('')
        return {
          ...defaults,
          voice: {
            ...defaults.voice,
            enabled: true,
            dictationMode: 'toggle',
            dictationHoldToRecord: true
          }
        }
      }
    }
    const full = track(
      openAppWindow({
        kind: 'workspace',
        html: 'index.html',
        restore: 'none',
        title: () => 'Orca',
        size: { width: 800, height: 600, minWidth: 400, minHeight: 300 },
        nativeSettings: autoVoiceSettings,
        getKeybindings: () => ({ 'voice.dictation': ['DoubleTap+Shift'] })
      })
    )
    const contents = full.webContents
    ipcMain.emit('ui:setSandboxedFrameFocused', { sender: contents }, true)

    const tapShift = (): boolean => {
      const down = new Event('before-input-event', { cancelable: true })
      const up = new Event('before-input-event', { cancelable: true })
      const shift = { key: 'Shift', code: 'ShiftLeft' }
      contents.emit('before-input-event', down, { ...shift, type: 'keyDown', shift: true })
      contents.emit('before-input-event', up, { ...shift, type: 'keyUp', shift: false })
      expect(up.defaultPrevented).toBe(false)
      return down.defaultPrevented
    }

    expect(tapShift()).toBe(false)
    expect(tapShift()).toBe(true)
    expect(contents.send).toHaveBeenCalledWith('ui:dictationKeyDown')
  })
})
