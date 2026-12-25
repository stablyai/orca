import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import { installMainWindowShortcutRouting } from './main-window-shortcut-routing'
import { setPluginChordSource } from '../../plugins/commands/plugin-chord-claims'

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
  setPluginChordSource(null)
})

function pressCtrl(
  key: string,
  code: string,
  focused: Partial<
    Pick<MainWindowFocusLifecycle, 'isMarkdownEditorFocused' | 'isFloatingTerminalInputFocused'>
  > = {}
) {
  const mainWindow = new BrowserWindow()
  const focus: MainWindowFocusLifecycle = {
    dispose: () => {},
    isFloatingPanelFocused: () => false,
    isFloatingTerminalInputFocused: () => false,
    isMarkdownEditorFocused: () => false,
    isRendererProcessGone: () => false,
    isShortcutRecorderFocused: () => false,
    isTerminalInputFocused: () => false,
    notifySystemResume: () => {},
    ...focused
  }
  installMainWindowShortcutRouting({ focus, mainWindow, nativeSettings: null })
  const preventDefault = vi.fn()
  mainWindow.webContents.emit(
    'before-input-event',
    { preventDefault },
    { type: 'keyDown', key, code, control: true, meta: false, alt: false, shift: false }
  )
  return { preventDefault, send: vi.mocked(mainWindow.webContents.send) }
}

it('leaves Ctrl+K on a non-Latin layout to the focused Markdown editor', () => {
  const { preventDefault, send } = pressCtrl('л', 'KeyK', { isMarkdownEditorFocused: () => true })
  expect(preventDefault).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('still opens the palette on Ctrl+K outside a Markdown editor', () => {
  const { preventDefault, send } = pressCtrl('л', 'KeyK')
  expect(preventDefault).toHaveBeenCalled()
  expect(send).toHaveBeenCalledWith('ui:toggleWorktreePalette')
})

it('leaves a key Orca passes to the floating terminal there, even when a plugin binds it', () => {
  setPluginChordSource({
    isRunnable: () => true,
    commands: () => [
      {
        pluginKey: 'local.sample',
        id: 'go',
        title: 'Go',
        context: 'global',
        handler: { type: 'worker' },
        keybindings: [{ key: 'Mod+B', when: 'global' }]
      }
    ]
  })
  const { preventDefault, send } = pressCtrl('b', 'KeyB', {
    isFloatingTerminalInputFocused: () => true
  })
  expect(preventDefault).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})
