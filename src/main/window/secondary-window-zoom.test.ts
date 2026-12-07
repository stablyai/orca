import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'

const mocks = vi.hoisted(
  (): {
    nextWebContentsId: number
    ipcListeners: Map<string, ((...args: unknown[]) => void)[]>
    constructedOptions: BrowserWindowConstructorOptions[]
  } => ({
    nextWebContentsId: 100,
    ipcListeners: new Map(),
    constructedOptions: []
  })
)

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  class FakeWebContents extends NodeEventEmitter {
    readonly id = mocks.nextWebContentsId++
    zoomLevel = 0
    loadingMainFrame = false
    session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
    getZoomLevel = (): number => this.zoomLevel
    setZoomLevel = (level: number): void => void (this.zoomLevel = level)
    isLoadingMainFrame = (): boolean => this.loadingMainFrame
    setWindowOpenHandler = vi.fn()
    setWebRTCIPHandlingPolicy = vi.fn()
    setBackgroundThrottling = vi.fn()
    getURL = (): string => ''
    isDestroyed = (): boolean => false
    send = vi.fn()
  }
  class FakeBrowserWindow extends NodeEventEmitter {
    static getFocusedWindow = (): FakeBrowserWindow | null => null
    readonly webContents = new FakeWebContents()
    readonly options: BrowserWindowConstructorOptions
    constructor(options: BrowserWindowConstructorOptions = {}) {
      super()
      this.options = options
      mocks.constructedOptions.push(options)
    }
    isDestroyed = (): boolean => false
    isMinimized = (): boolean => false
    isMaximized = (): boolean => false
    isFullScreen = (): boolean => false
    getBounds = () => ({ x: 40, y: 40, width: 1000, height: 700 })
    getNormalBounds = () => ({ x: 40, y: 40, width: 1000, height: 700 })
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
    setTitle = vi.fn()
    setWindowButtonPosition = vi.fn()
  }
  return {
    app: { isPackaged: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        const list = mocks.ipcListeners.get(channel) ?? []
        list.push(listener)
        mocks.ipcListeners.set(channel, list)
      },
      removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
        const list = mocks.ipcListeners.get(channel)
        if (!list) {
          return
        }
        const next = list.filter((item) => item !== listener)
        if (next.length > 0) {
          mocks.ipcListeners.set(channel, next)
        } else {
          mocks.ipcListeners.delete(channel)
        }
      },
      handle: vi.fn(),
      removeHandler: vi.fn()
    },
    nativeTheme: { shouldUseDarkColors: false, prefersReducedTransparency: false },
    powerMonitor: { on: vi.fn(), off: vi.fn() }
  }
})

import { openAppWindow } from './app-window-factory'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from './app-window-registry'
import { createOrFocusDashboardPopout } from './dashboard-popout-window'
import { seedAndResolveNewSecondaryWindowBounds } from './ownership/secondary-full-window-opener'
import { resolveMainWindowZoomLevel } from './secondary-window-zoom'
import { appWindowList } from './window-list/app-window-list-coordinator'

const mod = process.platform === 'darwin' ? { meta: true } : { control: true }

function emitIpc(channel: string, sender: unknown, payload: unknown): void {
  const listeners = mocks.ipcListeners.get(channel)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener({ sender }, payload)
  }
}

function pressKey(
  window: BrowserWindow,
  key: string,
  code: string,
  modifiers: Partial<{ meta: boolean; control: boolean; shift: boolean; alt: boolean }> = mod
): boolean {
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  window.webContents.emit('before-input-event', event, {
    type: 'keyDown',
    key,
    code,
    ...modifiers
  })
  return event.defaultPrevented
}

function emitZoomChanged(window: BrowserWindow, direction: 'in' | 'out'): boolean {
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  window.webContents.emit('zoom-changed', event, direction)
  return event.defaultPrevented
}

function createFakeNativeSettings(
  initial: {
    ui?: Partial<PersistedUIState>
    settings?: Partial<GlobalSettings>
  } = {}
): {
  projection: NativeSettingsProjection
  emitUIChanged: (updates: Partial<PersistedUIState>) => void
  updateSettings: (updates: Partial<GlobalSettings>) => void
} {
  let ui: PersistedUIState = { ...getDefaultUIState(), ...initial.ui }
  let settings: GlobalSettings = { ...getDefaultSettings('/tmp'), ...initial.settings }
  const uiListeners = new Set<(next: Readonly<PersistedUIState>) => void>()
  return {
    projection: {
      getSettings: () => settings,
      getUI: () => ui,
      onSettingsChanged: () => () => {},
      onUIChanged: (listener) => {
        uiListeners.add(listener)
        return () => uiListeners.delete(listener)
      },
      requestCoreWrite: async () => {}
    },
    emitUIChanged: (updates) => {
      ui = { ...ui, ...updates }
      for (const listener of uiListeners) {
        listener(ui)
      }
    },
    updateSettings: (updates) => {
      settings = { ...settings, ...updates }
    }
  }
}

function registerFakeMainWindow(zoomLevel: number, loadingMainFrame = false): BrowserWindow {
  class FakeMainWebContents extends EventEmitter {
    readonly id = mocks.nextWebContentsId++
    isDestroyed = (): boolean => false
    getZoomLevel = (): number => zoomLevel
    isLoadingMainFrame = (): boolean => loadingMainFrame
    send = vi.fn()
  }
  class FakeMainWindow extends EventEmitter {
    readonly webContents = new FakeMainWebContents()
    isDestroyed = (): boolean => false
    isFocused = (): boolean => false
  }
  const win = new FakeMainWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeMainWindow implements the registry/zoom surface read by resolveMainWindowZoomLevel
  const asWin = win as unknown as BrowserWindow
  registerAppWindow(asWin, { kind: 'main', restore: 'window-list', windowKey: MAIN_WINDOW_KEY })
  return asWin
}

const opened: BrowserWindow[] = []

function openSecondary(
  kind: Exclude<AppWindowKind, 'main' | 'dashboard' | 'space'>,
  nativeSettings: NativeSettingsProjection,
  extra?: Partial<Parameters<typeof openAppWindow>[0]>
): BrowserWindow {
  const win = openAppWindow({
    kind,
    html: 'index.html',
    restore: 'window-list',
    title: () => `Orca ${kind}`,
    size: { width: 1000, height: 700, minWidth: 480, minHeight: 360 },
    nativeSettings,
    ...extra
  })
  opened.push(win)
  return win
}

describe('secondary full window per-window zoom', () => {
  beforeEach(() => {
    mocks.ipcListeners.clear()
    mocks.constructedOptions.length = 0
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    for (const win of opened.splice(0)) {
      win.emit('closed')
    }
    appWindowList.dispose()
    resetAppWindowRegistryForTests()
  })

  it.each(['project', 'workspace', 'bot'] as const)(
    'isolates Chromium zoomMode and routes Cmd +/-/0 and zoom-changed only to the %s window',
    (kind) => {
      const { projection } = createFakeNativeSettings()
      const main = registerFakeMainWindow(0)
      const popout = openSecondary(kind, projection)
      const sibling = openSecondary('workspace', projection)

      expect(mocks.constructedOptions[0]?.webPreferences?.zoomMode).toBe('isolated')
      expect(mocks.constructedOptions[1]?.webPreferences?.zoomMode).toBe('isolated')

      expect(pressKey(popout, '=', 'Equal')).toBe(true)
      expect(pressKey(popout, '-', 'Minus')).toBe(true)
      expect(pressKey(popout, '0', 'Digit0')).toBe(true)
      expect(emitZoomChanged(popout, 'in')).toBe(true)
      expect(emitZoomChanged(popout, 'out')).toBe(true)
      expect(pressKey(popout, 'k', 'KeyK')).toBe(false)

      expect(popout.webContents.send).toHaveBeenCalledTimes(5)
      expect(popout.webContents.send).toHaveBeenNthCalledWith(1, 'terminal:zoom', 'in')
      expect(popout.webContents.send).toHaveBeenNthCalledWith(2, 'terminal:zoom', 'out')
      expect(popout.webContents.send).toHaveBeenNthCalledWith(3, 'terminal:zoom', 'reset')
      expect(popout.webContents.send).toHaveBeenNthCalledWith(4, 'terminal:zoom', 'in')
      expect(popout.webContents.send).toHaveBeenNthCalledWith(5, 'terminal:zoom', 'out')
      expect(main.webContents.send).not.toHaveBeenCalled()
      expect(sibling.webContents.send).not.toHaveBeenCalled()
    }
  )

  it('starts new windows at main window current zoom and ignores later main uiZoomLevel changes', () => {
    const { projection, emitUIChanged } = createFakeNativeSettings({ ui: { uiZoomLevel: 0.5 } })
    registerFakeMainWindow(1.5)

    const popout = openSecondary('project', projection)
    const dashboard = createOrFocusDashboardPopout(projection)
    opened.push(dashboard)

    popout.webContents.emit('dom-ready')
    dashboard.webContents.emit('dom-ready')
    expect(popout.webContents.getZoomLevel()).toBe(1.5)
    expect(dashboard.webContents.getZoomLevel()).toBe(1.5)

    // Main window zooming later must not alter open secondary or companion windows.
    emitUIChanged({ uiZoomLevel: -1 })
    expect(popout.webContents.getZoomLevel()).toBe(1.5)
    expect(dashboard.webContents.getZoomLevel()).toBe(1.5)
  })

  it('falls back to persisted main zoom when main is loading or closed, and honors getInitialZoomLevel on reload', () => {
    const { projection } = createFakeNativeSettings({ ui: { uiZoomLevel: 1 } })
    expect(resolveMainWindowZoomLevel(projection)).toBe(1)

    registerFakeMainWindow(0, true)
    expect(resolveMainWindowZoomLevel(projection)).toBe(1)

    let savedPopoutZoom = 1
    const popout = openSecondary('workspace', projection, {
      getInitialZoomLevel: () => savedPopoutZoom
    })
    popout.webContents.emit('dom-ready')
    expect(popout.webContents.getZoomLevel()).toBe(1)

    // After the user zooms this popout locally and reloads, dom-ready restores the popout's own zoom.
    savedPopoutZoom = 2.5
    popout.webContents.emit('dom-ready')
    expect(popout.webContents.getZoomLevel()).toBe(2.5)
  })

  it('honors custom keybindings, per-window terminal-first focus, and cleans up IPC listeners on close', () => {
    const { projection } = createFakeNativeSettings({
      settings: { terminalShortcutPolicy: 'terminal-first' }
    })
    const winA = openSecondary('workspace', projection, {
      getKeybindings: () => ({ 'zoom.in': ['Ctrl+E'] })
    })
    const winB = openSecondary('workspace', projection, {
      getKeybindings: () => ({ 'zoom.in': ['Ctrl+E'] })
    })

    // Default Mod+= no longer matches once overridden.
    expect(pressKey(winA, '=', 'Equal')).toBe(false)
    // Custom Ctrl+E matches in app context.
    expect(pressKey(winA, 'e', 'KeyE', { control: true })).toBe(true)
    expect(winA.webContents.send).toHaveBeenLastCalledWith('terminal:zoom', 'in')

    // Terminal focus in winA yields Ctrl+E under terminal-first, without affecting winB.
    emitIpc('ui:setTerminalInputFocused', winA.webContents, true)
    expect(pressKey(winA, 'e', 'KeyE', { control: true })).toBe(false)
    expect(pressKey(winB, 'e', 'KeyE', { control: true })).toBe(true)
    expect(winB.webContents.send).toHaveBeenLastCalledWith('terminal:zoom', 'in')

    // Closing windows detaches their ipcMain focus listeners.
    winA.emit('closed')
    winB.emit('closed')
    opened.length = 0
    expect(mocks.ipcListeners.get('ui:setTerminalInputFocused')).toBeUndefined()
    expect(mocks.ipcListeners.get('ui:setFloatingFocus')).toBeUndefined()
  })

  it('seeds a newly popped-out window with main window zoom even when popped out from a zoomed secondary window', () => {
    const { projection } = createFakeNativeSettings({ ui: { uiZoomLevel: 0.5 } })
    registerFakeMainWindow(0.5)
    const zoomedProject = openSecondary('project', projection, { windowKey: 'proj-zoomed' })
    zoomedProject.emit('focus')
    appWindowList.ui.seed('proj-zoomed', { sidebarOpen: false, uiZoomLevel: 2.5 })

    seedAndResolveNewSecondaryWindowBounds({
      kind: 'workspace',
      windowKey: 'ws-new',
      nativeSettings: projection
    })

    const seeded = appWindowList.ui.get('ws-new')
    expect(seeded?.uiZoomLevel).toBe(0.5)
    expect(seeded?.sidebarOpen).toBe(false)
  })
})
