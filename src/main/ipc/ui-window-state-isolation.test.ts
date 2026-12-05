import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Display } from 'electron'
import { getDefaultUIState } from '../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { Store } from '../persistence/loading-store/store'

type FakeDisplay = Pick<Display, 'id' | 'bounds' | 'workArea' | 'scaleFactor'>
type IpcHandler = (event: { sender: FakeWebContents }, ...args: unknown[]) => unknown

const mocks = vi.hoisted(
  (): {
    displays: FakeDisplay[]
    handlers: Map<string, IpcHandler>
    onListeners: Map<string, ((...args: unknown[]) => void)[]>
    rebuildAppMenuCalls: number
  } => ({
    displays: [],
    handlers: new Map<string, IpcHandler>(),
    onListeners: new Map<string, ((...args: unknown[]) => void)[]>(),
    rebuildAppMenuCalls: 0
  })
)

vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      mocks.handlers.delete(channel)
    },
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const list = mocks.onListeners.get(channel) ?? []
      list.push(listener)
      mocks.onListeners.set(channel, list)
    },
    removeAllListeners: (channel: string) => {
      mocks.onListeners.delete(channel)
    }
  },
  screen: {
    getAllDisplays: () => mocks.displays,
    getDisplayMatching: () => mocks.displays[0]
  }
}))

vi.mock('../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: () => {
    mocks.rebuildAppMenuCalls += 1
  }
}))

import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../window/app-window-registry'
import { AppWindowListCoordinator } from '../window/window-list/app-window-list-coordinator'
import { registerUIHandlers } from './ui'

const PRIMARY_DISPLAY: FakeDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  scaleFactor: 2
}

let nextWebContentsId = 500

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  destroyed = false
  readonly sent: { channel: string; payload: unknown }[] = []

  isDestroyed = (): boolean => this.destroyed
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeBrowserWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  maximized = false
  fullScreen = false
  minimized = false
  visible = true
  bounds = { x: 40, y: 40, width: 1200, height: 800 }

  isDestroyed = (): boolean => this.destroyed
  isMaximized = (): boolean => this.maximized
  isFullScreen = (): boolean => this.fullScreen
  isMinimized = (): boolean => this.minimized
  isVisible = (): boolean => this.visible
  getBounds = () => ({ ...this.bounds })
  getNormalBounds = () => ({ ...this.bounds })
}

function asBrowserWindow(win: FakeBrowserWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserWindow implements the BrowserWindow surface exercised by window-list and registry tests.
  return win as unknown as BrowserWindow
}

function createFakeStore(initial: Partial<PersistedUIState> = {}): Store {
  let ui: PersistedUIState = {
    ...getDefaultUIState(),
    sidebarOpen: true,
    sidebarWidth: 280,
    rightSidebarOpen: true,
    rightSidebarWidth: 350,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    activityBarPosition: 'top',
    statusBarVisible: true,
    markdownTocPanelWidth: 240,
    combinedDiffFileTreeWidth: 256,
    groupBy: 'repo',
    sortBy: 'recent',
    collapsedGroups: [],
    hideSleepingWorkspaces: false,
    alwaysShowDefaultBranchWorkspace: true,
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    petVisible: true,
    ...initial
  }
  const listeners = new Set<(next: PersistedUIState) => void>()
  const fakeStore: Pick<Store, 'getUI' | 'updateUI' | 'onUIChanged' | 'recordFeatureInteraction'> =
    {
      getUI: () => ({ ...ui, collapsedGroups: [...ui.collapsedGroups] }),
      updateUI: (updates: Partial<PersistedUIState>) => {
        ui = { ...ui, ...updates }
        const snapshot = { ...ui, collapsedGroups: [...ui.collapsedGroups] }
        for (const listener of listeners) {
          listener(snapshot)
        }
      },
      onUIChanged: (listener: (next: PersistedUIState) => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      recordFeatureInteraction: vi.fn()
    }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registerUIHandlers only accesses the four Store methods implemented by fakeStore.
  return fakeStore as unknown as Store
}

function openRegisteredWindow(kind: AppWindowKind, windowKey: string): FakeBrowserWindow {
  const win = new FakeBrowserWindow()
  registerAppWindow(asBrowserWindow(win), {
    kind,
    restore: 'window-list',
    windowKey
  })
  return win
}

function isPersistedUIState(value: unknown): value is PersistedUIState {
  return typeof value === 'object' && value !== null && 'rightSidebarOpen' in value
}

function expectPersistedUIState(value: unknown): PersistedUIState {
  if (!isPersistedUIState(value)) {
    throw new Error('Expected PersistedUIState payload')
  }
  return value
}

function invokeGetUI(win: FakeBrowserWindow): PersistedUIState {
  const handler = mocks.handlers.get('ui:get')
  if (!handler) {
    throw new Error('Missing handler for ui:get')
  }
  return expectPersistedUIState(handler({ sender: win.webContents }))
}

function invokeSetUI(win: FakeBrowserWindow, payload: Partial<PersistedUIState>): void {
  const handler = mocks.handlers.get('ui:set')
  if (!handler) {
    throw new Error('Missing handler for ui:set')
  }
  handler({ sender: win.webContents }, payload)
}

describe('multi-window per-window UI state isolation and restore', () => {
  let profileDir: string

  beforeEach(() => {
    mocks.displays = [PRIMARY_DISPLAY]
    mocks.handlers.clear()
    mocks.onListeners.clear()
    mocks.rebuildAppMenuCalls = 0
    resetAppWindowRegistryForTests()
    profileDir = mkdtempSync(join(tmpdir(), 'orca-mw-ui-'))
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
    rmSync(profileDir, { recursive: true, force: true })
  })

  const PER_WINDOW_TOGGLES: readonly {
    readonly key: keyof PersistedUIState
    readonly nextValue: unknown
    readonly initialValue: unknown
  }[] = [
    { key: 'rightSidebarOpen', initialValue: true, nextValue: false },
    { key: 'rightSidebarWidth', initialValue: 350, nextValue: 460 },
    { key: 'rightSidebarTab', initialValue: 'explorer', nextValue: 'source-control' },
    { key: 'rightSidebarExplorerView', initialValue: 'files', nextValue: 'search' },
    { key: 'activityBarPosition', initialValue: 'top', nextValue: 'side' },
    { key: 'sidebarOpen', initialValue: true, nextValue: false },
    { key: 'sidebarWidth', initialValue: 280, nextValue: 340 },
    { key: 'statusBarVisible', initialValue: true, nextValue: false },
    { key: 'markdownTocPanelWidth', initialValue: 240, nextValue: 310 },
    { key: 'combinedDiffFileTreeWidth', initialValue: 256, nextValue: 330 },
    { key: 'groupBy', initialValue: 'repo', nextValue: 'workspace-status' },
    { key: 'sortBy', initialValue: 'recent', nextValue: 'name' },
    { key: 'collapsedGroups', initialValue: [], nextValue: ['group-1', 'group-2'] },
    { key: 'hideSleepingWorkspaces', initialValue: false, nextValue: true },
    { key: 'alwaysShowDefaultBranchWorkspace', initialValue: true, nextValue: false },
    { key: 'hideDefaultBranchWorkspace', initialValue: false, nextValue: true },
    { key: 'hideAutomationGeneratedWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideCliCreatedWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideDetachedHeadWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideWorkspacesFromOtherDevices', initialValue: false, nextValue: true }
  ]

  it('keeps main and secondary window B unchanged when every fixed per-window item is toggled in secondary window A', async () => {
    const store = createFakeStore()
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const winA = openRegisteredWindow('project', 'proj-a')
    const winB = openRegisteredWindow('workspace', 'ws-b')

    // Initial startup ui:get seeds each secondary window from defaults/main.
    invokeGetUI(mainWin)
    invokeGetUI(winA)
    invokeGetUI(winB)

    for (const { key, initialValue, nextValue } of PER_WINDOW_TOGGLES) {
      invokeSetUI(winA, { [key]: nextValue })

      const aUI = invokeGetUI(winA)
      const bUI = invokeGetUI(winB)
      const mainUI = invokeGetUI(mainWin)

      expect(aUI[key], `window A updated ${key}`).toEqual(nextValue)
      expect(bUI[key], `window B unchanged for ${key}`).toEqual(initialValue)
      expect(mainUI[key], `main unchanged for ${key}`).toEqual(initialValue)
    }

    expect(mainWin.webContents.sent).toEqual([])
    expect(winB.webContents.sent).toEqual([])
    expect(mocks.rebuildAppMenuCalls).toBe(1)
    coordinator.dispose()
  })

  it('keeps secondary window B unchanged when every fixed per-window item is toggled in main', async () => {
    const store = createFakeStore()
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const winB = openRegisteredWindow('project', 'proj-b')

    invokeGetUI(mainWin)
    invokeGetUI(winB)

    for (const { key, initialValue, nextValue } of PER_WINDOW_TOGGLES) {
      invokeSetUI(mainWin, { [key]: nextValue })

      const mainUI = invokeGetUI(mainWin)
      const bUI = invokeGetUI(winB)

      expect(mainUI[key], `main updated ${key}`).toEqual(nextValue)
      expect(bUI[key], `window B unchanged for ${key}`).toEqual(initialValue)
    }

    // Main keeps single-window notifications; secondary receives zero chrome broadcasts.
    expect(mainWin.webContents.sent.length).toBe(PER_WINDOW_TOGGLES.length)
    expect(winB.webContents.sent).toEqual([])
    coordinator.dispose()
  })

  it('broadcasts shared app-wide fields to every window while preserving each window’s own chrome state', async () => {
    const store = createFakeStore()
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const winA = openRegisteredWindow('project', 'proj-a')
    const winB = openRegisteredWindow('workspace', 'ws-b')

    invokeGetUI(mainWin)
    invokeGetUI(winA)
    invokeGetUI(winB)

    invokeSetUI(winA, {
      rightSidebarOpen: false,
      rightSidebarWidth: 440,
      activityBarPosition: 'side'
    })
    invokeSetUI(winB, {
      rightSidebarOpen: true,
      rightSidebarWidth: 290,
      rightSidebarTab: 'checks'
    })

    // Mixed patch from winA: per-window rightSidebarTab + shared petVisible.
    invokeSetUI(winA, {
      rightSidebarTab: 'ports',
      petVisible: false
    })

    expect(store.getUI().petVisible).toBe(false)
    expect(store.getUI().rightSidebarTab).toBe('explorer')

    const mainPush = expectPersistedUIState(mainWin.webContents.sent.at(-1)?.payload)
    const aPush = expectPersistedUIState(winA.webContents.sent.at(-1)?.payload)
    const bPush = expectPersistedUIState(winB.webContents.sent.at(-1)?.payload)

    expect(mainPush.petVisible).toBe(false)
    expect(mainPush.rightSidebarOpen).toBe(true)
    expect(mainPush.rightSidebarTab).toBe('explorer')
    expect(mainPush.activityBarPosition).toBe('top')

    expect(aPush.petVisible).toBe(false)
    expect(aPush.rightSidebarOpen).toBe(false)
    expect(aPush.rightSidebarWidth).toBe(440)
    expect(aPush.rightSidebarTab).toBe('ports')
    expect(aPush.activityBarPosition).toBe('side')

    expect(bPush.petVisible).toBe(false)
    expect(bPush.rightSidebarOpen).toBe(true)
    expect(bPush.rightSidebarWidth).toBe(290)
    expect(bPush.rightSidebarTab).toBe('checks')
    expect(bPush.activityBarPosition).toBe('top')

    coordinator.dispose()
  })

  it('persists and restores each window’s own chrome state across relaunch without altering main persistence', async () => {
    const store = createFakeStore()

    // Session 1: configure distinct per-window state across main, project A, and workspace B.
    const session1 = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await session1.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session1 })

    const main1 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const projA1 = openRegisteredWindow('project', 'proj-a')
    const wsB1 = openRegisteredWindow('workspace', 'ws-b')

    invokeGetUI(main1)
    invokeGetUI(projA1)
    invokeGetUI(wsB1)

    invokeSetUI(main1, {
      rightSidebarOpen: false,
      rightSidebarWidth: 320,
      rightSidebarTab: 'explorer',
      sidebarOpen: true,
      sidebarWidth: 260,
      activityBarPosition: 'top',
      statusBarVisible: true
    })
    invokeSetUI(projA1, {
      rightSidebarOpen: true,
      rightSidebarWidth: 480,
      rightSidebarTab: 'source-control',
      sidebarOpen: false,
      sidebarWidth: 360,
      activityBarPosition: 'side',
      statusBarVisible: false,
      markdownTocPanelWidth: 300,
      combinedDiffFileTreeWidth: 340,
      groupBy: 'workspace-status',
      sortBy: 'name',
      collapsedGroups: ['in-progress'],
      hideSleepingWorkspaces: true,
      hideDefaultBranchWorkspace: true
    })
    invokeSetUI(wsB1, {
      rightSidebarOpen: false,
      rightSidebarWidth: 295,
      rightSidebarTab: 'checks',
      activityBarPosition: 'top',
      markdownTocPanelWidth: 210
    })

    session1.freezeAndFlushForQuit()
    session1.dispose()
    resetAppWindowRegistryForTests()

    // Session 2 (relaunch): load window-list.json from disk and restore secondary windows.
    const session2 = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5,
      yieldAfterPaint: () => Promise.resolve()
    })
    await session2.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session2 })

    const restoredByKey = new Map<string, FakeBrowserWindow>()
    session2.registerSecondaryWindowOpener('project', (planned) => {
      const win = openRegisteredWindow('project', planned.windowKey)
      restoredByKey.set(planned.windowKey, win)
      return asBrowserWindow(win)
    })
    session2.registerSecondaryWindowOpener('workspace', (planned) => {
      const win = openRegisteredWindow('workspace', planned.windowKey)
      restoredByKey.set(planned.windowKey, win)
      return asBrowserWindow(win)
    })

    const main2 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const restoreResult = await session2.restoreSecondaryWindowsAfterPrimary(asBrowserWindow(main2))
    expect(restoreResult.restoredKeys).toEqual(['proj-a', 'ws-b'])

    const mainUI = invokeGetUI(main2)
    const projAUI = invokeGetUI(restoredByKey.get('proj-a')!)
    const wsBUI = invokeGetUI(restoredByKey.get('ws-b')!)

    // Main retains its single-window persisted store values.
    expect(mainUI.rightSidebarOpen).toBe(false)
    expect(mainUI.rightSidebarWidth).toBe(320)
    expect(mainUI.rightSidebarTab).toBe('explorer')
    expect(mainUI.sidebarOpen).toBe(true)
    expect(mainUI.sidebarWidth).toBe(260)
    expect(mainUI.activityBarPosition).toBe('top')
    expect(mainUI.statusBarVisible).toBe(true)

    // Project window A restores its own values from window-list.json.
    expect(projAUI.rightSidebarOpen).toBe(true)
    expect(projAUI.rightSidebarWidth).toBe(480)
    expect(projAUI.rightSidebarTab).toBe('source-control')
    expect(projAUI.sidebarOpen).toBe(false)
    expect(projAUI.sidebarWidth).toBe(360)
    expect(projAUI.activityBarPosition).toBe('side')
    expect(projAUI.statusBarVisible).toBe(false)
    expect(projAUI.markdownTocPanelWidth).toBe(300)
    expect(projAUI.combinedDiffFileTreeWidth).toBe(340)
    expect(projAUI.groupBy).toBe('workspace-status')
    expect(projAUI.sortBy).toBe('name')
    expect(projAUI.collapsedGroups).toEqual(['in-progress'])
    expect(projAUI.hideSleepingWorkspaces).toBe(true)
    expect(projAUI.hideDefaultBranchWorkspace).toBe(true)

    // Workspace window B restores its own distinct values.
    expect(wsBUI.rightSidebarOpen).toBe(false)
    expect(wsBUI.rightSidebarWidth).toBe(295)
    expect(wsBUI.rightSidebarTab).toBe('checks')
    expect(wsBUI.activityBarPosition).toBe('top')
    expect(wsBUI.markdownTocPanelWidth).toBe(210)

    session2.dispose()
  })
})
