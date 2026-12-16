import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'

const electron = vi.hoisted(
  (): {
    ipcHandlers: Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>
  } => ({
    ipcHandlers: new Map()
  })
)

vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn(),
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    ) => electron.ipcHandlers.set(channel, listener),
    removeHandler: (channel: string) => electron.ipcHandlers.delete(channel)
  },
  Menu: {
    getApplicationMenu: () => null
  }
}))

import { ensureAppWindowChromeIpcInstalled } from './app-window-chrome-ipc'
import { registerAppWindow, resetAppWindowRegistryForTests } from './app-window-registry'

let nextWebContentsId = 900

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  fullScreen = false
  isDestroyed = (): boolean => this.destroyed
  isFullScreen = (): boolean => this.fullScreen
}

function asBrowserWindow(win: FakeBrowserWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserWindow implements the BrowserWindow surface exercised by app-window-chrome-ipc.
  return win as unknown as BrowserWindow
}

function invokeEventFor(sender: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only event.sender.
  return { sender } as unknown as IpcMainInvokeEvent
}

describe('window:isFullScreen IPC handler', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    ensureAppWindowChromeIpcInstalled()
  })

  it('reports fullscreen state for registered full windows only', () => {
    const handler = electron.ipcHandlers.get('window:isFullScreen')
    expect(handler).toBeTypeOf('function')

    const mainWindow = new FakeBrowserWindow()
    mainWindow.fullScreen = true
    registerAppWindow(asBrowserWindow(mainWindow), { kind: 'main', restore: 'window-list' })

    const companionWindow = new FakeBrowserWindow()
    companionWindow.fullScreen = true
    registerAppWindow(asBrowserWindow(companionWindow), {
      kind: 'dashboard',
      restore: 'own'
    })

    const unregisteredWindow = new FakeBrowserWindow()
    unregisteredWindow.fullScreen = true

    expect(handler!(invokeEventFor(mainWindow.webContents))).toBe(true)
    mainWindow.fullScreen = false
    expect(handler!(invokeEventFor(mainWindow.webContents))).toBe(false)

    mainWindow.fullScreen = true
    mainWindow.destroyed = true
    expect(handler!(invokeEventFor(mainWindow.webContents))).toBe(false)

    expect(handler!(invokeEventFor(companionWindow.webContents))).toBe(false)
    expect(handler!(invokeEventFor(unregisteredWindow.webContents))).toBe(false)
  })
})
