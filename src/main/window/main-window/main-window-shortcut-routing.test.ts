import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings, getDefaultUIState } from '../../../shared/orca-profiles/constants'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import { installMainWindowShortcutRouting } from './main-window-shortcut-routing'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeWebContents extends EventEmitter {
    send = vi.fn()
  }
  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents()
  }
  return { app: { isPackaged: true }, BrowserWindow: FakeBrowserWindow }
})

const originalPlatform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

function pressCtrlK(key: string, markdownEditorFocused: boolean) {
  const mainWindow = new BrowserWindow()
  const focus: MainWindowFocusLifecycle = {
    dispose: () => {},
    isFloatingPanelFocused: () => false,
    isFloatingTerminalInputFocused: () => false,
    isMarkdownEditorFocused: () => markdownEditorFocused,
    isRendererProcessGone: () => false,
    isSandboxedFrameFocused: () => false,
    isShortcutRecorderFocused: () => false,
    isTerminalInputFocused: () => false,
    notifySystemResume: () => {}
  }
  installMainWindowShortcutRouting({ focus, mainWindow, nativeSettings: null })
  const preventDefault = vi.fn()
  mainWindow.webContents.emit(
    'before-input-event',
    { preventDefault },
    { type: 'keyDown', key, code: 'KeyK', control: true, meta: false, alt: false, shift: false }
  )
  return { preventDefault, send: vi.mocked(mainWindow.webContents.send) }
}

it('leaves Ctrl+K on a non-Latin layout to the focused Markdown editor', () => {
  const { preventDefault, send } = pressCtrlK('л', true)
  expect(preventDefault).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('still opens the palette on Ctrl+K outside a Markdown editor', () => {
  const { preventDefault, send } = pressCtrlK('л', false)
  expect(preventDefault).toHaveBeenCalled()
  expect(send).toHaveBeenCalledWith('ui:toggleWorktreePalette')
})

function doubleTapShiftForAutoDictation(sandboxedFrameFocused: boolean) {
  const mainWindow = new BrowserWindow()
  const focus: MainWindowFocusLifecycle = {
    dispose: () => {},
    isFloatingPanelFocused: () => false,
    isFloatingTerminalInputFocused: () => false,
    isMarkdownEditorFocused: () => false,
    isRendererProcessGone: () => false,
    isSandboxedFrameFocused: () => sandboxedFrameFocused,
    isShortcutRecorderFocused: () => false,
    isTerminalInputFocused: () => false,
    notifySystemResume: () => {}
  }
  const nativeSettings: NativeSettingsProjection = {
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
    },
    getUI: getDefaultUIState,
    onSettingsChanged: () => () => {},
    onUIChanged: () => () => {},
    requestCoreWrite: async () => {}
  }
  installMainWindowShortcutRouting({
    focus,
    mainWindow,
    nativeSettings,
    opts: { getKeybindings: () => ({ 'voice.dictation': ['DoubleTap+Shift'] }) }
  })
  const shift = {
    key: 'Shift',
    code: 'ShiftLeft',
    control: false,
    meta: false,
    alt: false,
    isAutoRepeat: false
  }
  const firstDown = { preventDefault: vi.fn() }
  const firstUp = { preventDefault: vi.fn() }
  const secondDown = { preventDefault: vi.fn() }
  mainWindow.webContents.emit('before-input-event', firstDown, {
    ...shift,
    type: 'keyDown',
    shift: true
  })
  mainWindow.webContents.emit('before-input-event', firstUp, {
    ...shift,
    type: 'keyUp',
    shift: false
  })
  mainWindow.webContents.emit('before-input-event', secondDown, {
    ...shift,
    type: 'keyDown',
    shift: true
  })
  return { preventDefault: secondDown.preventDefault, send: vi.mocked(mainWindow.webContents.send) }
}

it('dispatches Auto DoubleTap+Shift dictation when a sandboxed frame is focused and passes through otherwise', () => {
  const focused = doubleTapShiftForAutoDictation(true)
  expect(focused.preventDefault).toHaveBeenCalledTimes(1)
  expect(focused.send).toHaveBeenCalledWith('ui:dictationKeyDown')

  const unfocused = doubleTapShiftForAutoDictation(false)
  expect(unfocused.preventDefault).not.toHaveBeenCalled()
  expect(unfocused.send).not.toHaveBeenCalled()
})
