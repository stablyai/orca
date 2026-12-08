import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { MainWindowFocusLifecycle } from './main-window-focus-lifecycle'
import { installMainWindowShortcutRouting } from './main-window-shortcut-routing'

vi.mock('electron', () => ({
  app: { isPackaged: true }
}))

const primaryModifier =
  process.platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }

const focus: MainWindowFocusLifecycle = {
  dispose: () => {},
  isFloatingPanelFocused: () => false,
  isFloatingTerminalInputFocused: () => false,
  isMarkdownEditorFocused: () => false,
  isRendererProcessGone: () => false,
  isShortcutRecorderFocused: () => false,
  isTerminalInputFocused: () => false,
  notifySystemResume: () => {}
}

function createMainWindow(): {
  webContents: EventEmitter & { send: ReturnType<typeof vi.fn> }
} & EventEmitter {
  const webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    isDevToolsOpened: () => false
  })
  return Object.assign(new EventEmitter(), { webContents })
}

function pressActivityChord(
  mainWindow: ReturnType<typeof createMainWindow>,
  isAutoRepeat: boolean
): boolean {
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  mainWindow.webContents.emit('before-input-event', event, {
    type: 'keyDown',
    key: 'F8',
    code: 'F8',
    alt: true,
    shift: true,
    ...primaryModifier,
    isAutoRepeat
  })
  return event.defaultPrevented
}

describe('main window page-toggle shortcuts', () => {
  it('sends one page toggle when the chord repeats', () => {
    const mainWindow = createMainWindow()
    installMainWindowShortcutRouting({
      focus,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake window only emits before-input-event and records send().
      mainWindow: mainWindow as unknown as Electron.BrowserWindow,
      nativeSettings: null,
      opts: {
        getKeybindings: () => ({ 'view.activity': ['Mod+Alt+Shift+F8'] })
      }
    })

    expect(pressActivityChord(mainWindow, false)).toBe(true)
    expect(mainWindow.webContents.send).toHaveBeenCalledTimes(1)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('ui:togglePage', 'activity')

    expect(pressActivityChord(mainWindow, true)).toBe(true)
    expect(mainWindow.webContents.send).toHaveBeenCalledTimes(1)
  })
})
