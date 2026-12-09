import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const idleFocus: MainWindowFocusLifecycle = {
  dispose: () => {},
  isFloatingPanelFocused: () => false,
  isFloatingTerminalInputFocused: () => false,
  isMarkdownEditorFocused: () => false,
  isRendererProcessGone: () => false,
  isShortcutRecorderFocused: () => false,
  isTerminalInputFocused: () => false,
  notifySystemResume: () => {}
}

function pressCtrlK(key: string, markdownEditorFocused: boolean) {
  const mainWindow = new BrowserWindow()
  const focus: MainWindowFocusLifecycle = {
    ...idleFocus,
    isMarkdownEditorFocused: () => markdownEditorFocused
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

describe('main window page-toggle shortcuts', () => {
  it('sends one page toggle when the chord repeats', () => {
    const mainWindow = new BrowserWindow()
    installMainWindowShortcutRouting({
      focus: idleFocus,
      mainWindow,
      nativeSettings: null,
      opts: {
        getKeybindings: () => ({ 'view.activity': ['Mod+Alt+Shift+F8'] })
      }
    })
    const send = vi.mocked(mainWindow.webContents.send)

    const press = (isAutoRepeat: boolean): boolean => {
      const event = {
        defaultPrevented: false,
        preventDefault(): void {
          this.defaultPrevented = true
        }
      }
      // Mod is Ctrl while this file pins the platform to win32.
      mainWindow.webContents.emit('before-input-event', event, {
        type: 'keyDown',
        key: 'F8',
        code: 'F8',
        alt: true,
        shift: true,
        meta: false,
        control: true,
        isAutoRepeat
      })
      return event.defaultPrevented
    }

    expect(press(false)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('ui:togglePage', 'activity')

    expect(press(true)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
