import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
