import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() }
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from './app-window-registry'
import { resolveZoomShortcutDirection } from './companion-window-zoom'
import { seedAndResolveNewSecondaryWindowBounds } from './ownership/secondary-full-window-opener'
import { resolveMainWindowZoomLevel } from './secondary-window-zoom'
import { appWindowList } from './window-list/app-window-list-coordinator'

let nextWebContentsId = 100

function fakeWindow(zoomLevel: number, loadingMainFrame = false): BrowserWindow {
  class FakeWebContents extends EventEmitter {
    readonly id = nextWebContentsId++
    isDestroyed = (): boolean => false
    getZoomLevel = (): number => zoomLevel
    isLoadingMainFrame = (): boolean => loadingMainFrame
  }
  class FakeWindow extends EventEmitter {
    readonly webContents = new FakeWebContents()
    isDestroyed = (): boolean => false
    isFocused = (): boolean => false
    getBounds = () => ({ x: 40, y: 40, width: 1000, height: 700 })
    getNormalBounds = () => ({ x: 40, y: 40, width: 1000, height: 700 })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements the registry/bounds/zoom surface read by resolveMainWindowZoomLevel and seedAndResolveNewSecondaryWindowBounds
  return new FakeWindow() as unknown as BrowserWindow
}

function fakeNativeSettings(options: {
  uiZoomLevel: number
  editorFontZoomLevel?: number
  chatFontSize?: number
}): NativeSettingsProjection {
  return {
    getSettings: () => ({
      ...getDefaultSettings('/tmp'),
      ...(options.chatFontSize !== undefined
        ? { nativeChatAppearance: { fontSize: options.chatFontSize } }
        : {})
    }),
    getUI: () => ({
      ...getDefaultUIState(),
      uiZoomLevel: options.uiZoomLevel,
      editorFontZoomLevel: options.editorFontZoomLevel ?? 0
    }),
    onSettingsChanged: () => () => {},
    onUIChanged: () => () => {},
    requestCoreWrite: async () => {}
  }
}

describe('per-window zoom invariants', () => {
  beforeEach(() => {
    appWindowList.dispose()
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    appWindowList.dispose()
    resetAppWindowRegistryForTests()
  })

  it('seeds a new pop-out with main window live UI zoom, editor zoom, and chat font size even when opened from a differently zoomed secondary', () => {
    const settings = fakeNativeSettings({
      uiZoomLevel: 1,
      editorFontZoomLevel: 2,
      chatFontSize: 16
    })
    expect(resolveMainWindowZoomLevel(settings)).toBe(1)

    const loadingMain = fakeWindow(0, true)
    registerAppWindow(loadingMain, {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })
    expect(resolveMainWindowZoomLevel(settings)).toBe(1)
    loadingMain.emit('closed')

    const liveMain = fakeWindow(0.5)
    registerAppWindow(liveMain, {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })
    const zoomedProject = fakeWindow(2.5)
    registerAppWindow(zoomedProject, {
      kind: 'project',
      restore: 'window-list',
      windowKey: 'proj-zoomed'
    })
    zoomedProject.emit('focus')
    appWindowList.ui.seed('proj-zoomed', {
      sidebarOpen: false,
      uiZoomLevel: 2.5,
      editorFontZoomLevel: 6,
      nativeChatFontSize: 22
    })

    seedAndResolveNewSecondaryWindowBounds({
      kind: 'workspace',
      windowKey: 'ws-new',
      nativeSettings: settings
    })

    const seeded = appWindowList.ui.get('ws-new')
    expect(seeded?.uiZoomLevel).toBe(0.5)
    expect(seeded?.editorFontZoomLevel).toBe(2)
    expect(seeded?.nativeChatFontSize).toBe(16)
    expect(seeded?.sidebarOpen).toBe(false)
  })

  it('resolves default and overridden zoom chords while honoring terminal-first context', () => {
    const mod = process.platform === 'darwin' ? { meta: true } : { control: true }
    expect(resolveZoomShortcutDirection({ key: '=', code: 'Equal', ...mod }, undefined)).toBe('in')
    expect(resolveZoomShortcutDirection({ key: '-', code: 'Minus', ...mod }, undefined)).toBe('out')
    expect(resolveZoomShortcutDirection({ key: '0', code: 'Digit0', ...mod }, undefined)).toBe(
      'reset'
    )
    expect(resolveZoomShortcutDirection({ key: 'k', code: 'KeyK', ...mod }, undefined)).toBeNull()

    const custom = { 'zoom.in': ['Ctrl+E'] }
    expect(
      resolveZoomShortcutDirection({ key: 'e', code: 'KeyE', control: true }, custom, {
        context: 'app',
        terminalShortcutPolicy: 'terminal-first'
      })
    ).toBe('in')
    expect(
      resolveZoomShortcutDirection({ key: 'e', code: 'KeyE', control: true }, custom, {
        context: 'terminal',
        terminalShortcutPolicy: 'terminal-first'
      })
    ).toBeNull()
  })
})
