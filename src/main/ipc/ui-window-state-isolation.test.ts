import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Display } from 'electron'
import { getDefaultSettings, getDefaultUIState } from '../../shared/orca-profiles/constants'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../shared/bots/sidebar/bot-sidebar-view'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { Store } from '../persistence/loading-store/store'
import type {
  GatedUsageProvider,
  ProviderUsagePolicy,
  ProviderUsagePolicyContext
} from '../rate-limits/service/service-types'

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

// Guests exist only once the browser hub has loaded.
vi.mock('../browser/hub/browser-hub-loader', async () => {
  const { browserSiteDisplayController } =
    await import('../browser/site-settings/display/browser-site-display-controller')
  return { getLoadedBrowserHub: () => ({ browserSiteDisplayController }) }
})

vi.mock('../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: () => {
    mocks.rebuildAppMenuCalls += 1
  }
}))

import { browserSiteDisplayController } from '../browser/site-settings/display/browser-site-display-controller'
import { configureBrowserSiteDisplayStore } from '../browser/site-settings/display/browser-site-display-store'
import { installStatusBarUsagePolicySync } from '../providers/accounts/status-bar-usage-policy-sync'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../window/app-window-registry'
import { AppWindowListCoordinator } from '../window/window-list/app-window-list-coordinator'
import { createDesktopStatusBarVisibilitySource } from '../window/window-list/window-status-bar-visibility'
import {
  resolveInitialSecondaryWindowChromeUI,
  SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH
} from '../window/ownership/secondary-window-initial-bounds'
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
  const settings = getDefaultSettings('/tmp')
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
    statusBarItems: ['deepseek'],
    markdownTocPanelWidth: 240,
    combinedDiffFileTreeWidth: 256,
    groupBy: 'repo',
    sortBy: 'recent',
    collapsedGroups: [],
    botChatFolds: {},
    hideSleepingWorkspaces: false,
    alwaysShowDefaultBranchWorkspace: true,
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    hidePoppedOutWorkspaces: false,
    petVisible: true,
    ...initial
  }
  const listeners = new Set<(next: PersistedUIState) => void>()
  const fakeStore: Pick<
    Store,
    'getSettings' | 'getUI' | 'updateUI' | 'onUIChanged' | 'recordFeatureInteraction'
  > = {
    getSettings: () => settings,
    getUI: () => ({
      ...ui,
      collapsedGroups: [...ui.collapsedGroups],
      ...(ui.botChatFolds ? { botChatFolds: { ...ui.botChatFolds } } : {})
    }),
    updateUI: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
      const snapshot = {
        ...ui,
        collapsedGroups: [...ui.collapsedGroups],
        ...(ui.botChatFolds ? { botChatFolds: { ...ui.botChatFolds } } : {})
      }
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise the Store methods implemented by fakeStore.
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
    { key: 'uiZoomLevel', initialValue: 0, nextValue: 1.5 },
    { key: 'editorFontZoomLevel', initialValue: 0, nextValue: 3 },
    { key: 'markdownTocPanelWidth', initialValue: 240, nextValue: 310 },
    { key: 'combinedDiffFileTreeWidth', initialValue: 256, nextValue: 330 },
    { key: 'groupBy', initialValue: 'repo', nextValue: 'workspace-status' },
    { key: 'sortBy', initialValue: 'recent', nextValue: 'name' },
    { key: 'projectOrderBy', initialValue: 'manual', nextValue: 'recent' },
    { key: 'collapsedGroups', initialValue: [], nextValue: ['section:projects', 'group-1'] },
    {
      key: 'botChatFolds',
      initialValue: {},
      nextValue: { 'local\u0000bot-1\u0000chat-home': 'open' }
    },
    { key: 'hideSleepingWorkspaces', initialValue: false, nextValue: true },
    { key: 'alwaysShowDefaultBranchWorkspace', initialValue: true, nextValue: false },
    { key: 'hideDefaultBranchWorkspace', initialValue: false, nextValue: true },
    { key: 'hideAutomationGeneratedWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideCliCreatedWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideDetachedHeadWorkspaces', initialValue: false, nextValue: true },
    { key: 'hideWorkspacesFromOtherDevices', initialValue: false, nextValue: true },
    { key: 'hideBotCreatedWorkspaces', initialValue: true, nextValue: false },
    {
      key: 'botSidebarView',
      initialValue: DEFAULT_BOT_SIDEBAR_VIEW,
      nextValue: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        sortBy: 'smart',
        hidePausedBots: true,
        hideSleepingBots: true,
        compactRows: true,
        hideBotChats: false,
        workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        hideSleepingWorkers: true
      }
    },
    { key: 'botsVisibleHostIds', initialValue: null, nextValue: ['local'] }
  ]

  const APP_WIDE_CARD_DISPLAY_TOGGLES: readonly {
    readonly key: keyof PersistedUIState
    readonly nextValue: unknown
  }[] = [
    { key: 'worktreeCardProperties', nextValue: ['status', 'pr'] },
    { key: 'showAgentModels', nextValue: true },
    { key: 'agentActivityDisplayMode', nextValue: 'full' },
    { key: 'hidePoppedOutWorkspaces', nextValue: true }
  ]

  it('isolates all per-window chrome, zoom, and sidebar filter fields across secondary and main windows', async () => {
    const store = createFakeStore()
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator.ui })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const winA = openRegisteredWindow('project', 'proj-a')
    const winB = openRegisteredWindow('workspace', 'ws-b')

    invokeGetUI(mainWin)
    invokeGetUI(winA)
    invokeGetUI(winB)

    for (const { key, initialValue, nextValue } of PER_WINDOW_TOGGLES) {
      invokeSetUI(winA, { [key]: nextValue })
      expect(invokeGetUI(winA)[key], `window A updated ${key}`).toEqual(nextValue)
      expect(invokeGetUI(winB)[key], `window B unchanged for ${key}`).toEqual(initialValue)
      expect(invokeGetUI(mainWin)[key], `main unchanged for ${key}`).toEqual(initialValue)
    }

    expect(mainWin.webContents.sent).toEqual([])
    expect(winB.webContents.sent).toEqual([])
    expect(mocks.rebuildAppMenuCalls).toBe(1)

    for (const { key, initialValue, nextValue } of PER_WINDOW_TOGGLES) {
      invokeSetUI(mainWin, { [key]: nextValue })
      expect(invokeGetUI(mainWin)[key], `main updated ${key}`).toEqual(nextValue)
      expect(invokeGetUI(winB)[key], `window B unchanged for main ${key}`).toEqual(initialValue)
    }

    expect(mainWin.webContents.sent.length).toBe(PER_WINDOW_TOGGLES.length)
    expect(winB.webContents.sent).toEqual([])
    coordinator.dispose()
  })

  it('seeds a new popped-out window from main filters and keeps card display app-wide without leaking per-window filters', async () => {
    const store = createFakeStore({
      groupBy: 'workspace-status',
      sortBy: 'name',
      collapsedGroups: ['projects', 'bots'],
      botChatFolds: { 'local\u0000bot-1\u0000chat-home': 'open' },
      hideSleepingWorkspaces: true,
      hideBotCreatedWorkspaces: undefined,
      botSidebarView: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        sortBy: 'recent',
        hidePausedBots: true,
        hideSleepingWorkers: true
      }
    })
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator.ui })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const winA = openRegisteredWindow('project', 'proj-a')
    const winB = openRegisteredWindow('bot', 'bot-b')

    invokeGetUI(mainWin)
    const initialA = invokeGetUI(winA)
    const initialB = invokeGetUI(winB)

    // Popped-out windows start from the main window's values when they open, but always start unfolded.
    expect(initialA.groupBy).toBe('workspace-status')
    expect(initialA.sortBy).toBe('name')
    expect(initialA.collapsedGroups).toEqual([])
    expect(initialA.botChatFolds).toEqual({})
    expect(initialA.hideSleepingWorkspaces).toBe(true)
    expect(initialA.hideBotCreatedWorkspaces).toBe(true)
    expect(initialB.collapsedGroups).toEqual([])
    expect(initialB.botChatFolds).toEqual({})
    expect(initialB.botSidebarView).toEqual({
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      sortBy: 'recent',
      hidePausedBots: true,
      hideSleepingWorkers: true
    })

    // A secondary window that writes before reading (ui:set fallback seed) also starts unfolded.
    const winC = openRegisteredWindow('workspace', 'ws-c')
    invokeSetUI(winC, { sortBy: 'recent' })
    expect(invokeGetUI(winC).collapsedGroups).toEqual([])
    expect(invokeGetUI(winC).groupBy).toBe('workspace-status')

    // Main toggles an initially-absent optional flag; secondary windows must not receive it even after a shared broadcast.
    invokeSetUI(mainWin, { hideBotCreatedWorkspaces: false, hideSleepingWorkspaces: false })

    invokeSetUI(winA, {
      rightSidebarOpen: false,
      rightSidebarWidth: 440,
      activityBarPosition: 'side',
      groupBy: 'pr-status',
      sortBy: 'manual',
      hideDetachedHeadWorkspaces: true
    })
    invokeSetUI(winB, {
      rightSidebarOpen: true,
      rightSidebarWidth: 290,
      rightSidebarTab: 'checks',
      botSidebarView: {
        sortBy: 'name',
        hidePausedBots: false,
        hideSleepingBots: true,
        hideSharedBots: false,
        hidePoppedOutBots: false,
        compactRows: true,
        hideBotChats: false,
        workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        hideSleepingWorkers: false
      },
      botsVisibleHostIds: ['local']
    })

    // App-wide Card display writes from a secondary window update main and broadcast everywhere while preserving each window's filters.
    const sharedPatch: Partial<PersistedUIState> = Object.fromEntries(
      APP_WIDE_CARD_DISPLAY_TOGGLES.map(({ key, nextValue }) => [key, nextValue])
    )
    invokeSetUI(winA, { ...sharedPatch, rightSidebarTab: 'ports' })

    for (const { key, nextValue } of APP_WIDE_CARD_DISPLAY_TOGGLES) {
      expect(store.getUI()[key], `store shared ${key}`).toEqual(nextValue)
    }
    expect(store.getUI().rightSidebarTab).toBe('explorer')
    expect(store.getUI().groupBy).toBe('workspace-status')
    expect(store.getUI().sortBy).toBe('name')
    expect(store.getUI().hideDetachedHeadWorkspaces).toBe(false)

    const mainPush = expectPersistedUIState(mainWin.webContents.sent.at(-1)?.payload)
    const aPush = expectPersistedUIState(winA.webContents.sent.at(-1)?.payload)
    const bPush = expectPersistedUIState(winB.webContents.sent.at(-1)?.payload)

    for (const { key, nextValue } of APP_WIDE_CARD_DISPLAY_TOGGLES) {
      expect(mainPush[key]).toEqual(nextValue)
      expect(aPush[key]).toEqual(nextValue)
      expect(bPush[key]).toEqual(nextValue)
    }
    expect(mainPush.rightSidebarTab).toBe('explorer')
    expect(aPush.rightSidebarOpen).toBe(false)
    expect(aPush.rightSidebarWidth).toBe(440)
    expect(aPush.rightSidebarTab).toBe('ports')
    expect(aPush.activityBarPosition).toBe('side')
    expect(aPush.groupBy).toBe('pr-status')
    expect(aPush.sortBy).toBe('manual')
    expect(aPush.hideSleepingWorkspaces).toBe(true)
    expect(aPush.hideBotCreatedWorkspaces).toBe(true)
    expect(aPush.hideDetachedHeadWorkspaces).toBe(true)
    expect(bPush.rightSidebarWidth).toBe(290)
    expect(bPush.rightSidebarTab).toBe('checks')
    expect(bPush.botSidebarView).toEqual({
      sortBy: 'name',
      hidePausedBots: false,
      hideSleepingBots: true,
      hideSharedBots: false,
      hidePoppedOutBots: false,
      compactRows: true,
      hideBotChats: false,
      workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
      hideSleepingWorkers: false
    })
    expect(bPush.botsVisibleHostIds).toEqual(['local'])

    // Resetting botsVisibleHostIds back to null (all hosts) persists cleanly per window.
    invokeSetUI(winB, { botsVisibleHostIds: null })
    expect(invokeGetUI(winB).botsVisibleHostIds).toBeNull()

    coordinator.dispose()
  })

  it('keeps provider usage polling active while any status-bar-capable window shows the status bar', async () => {
    const store = createFakeStore({ statusBarVisible: true, statusBarItems: ['deepseek'] })
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator.ui })

    let policyResolver:
      | ((provider: GatedUsageProvider, context: ProviderUsagePolicyContext) => ProviderUsagePolicy)
      | null = null
    const reconcileProviderUsage = vi.fn()
    const unsubscribeSync = installStatusBarUsagePolicySync(
      store,
      {
        setProviderUsagePolicyResolver: (resolver) => {
          policyResolver = resolver
        },
        reconcileProviderUsage
      },
      createDesktopStatusBarVisibilitySource(coordinator.ui)
    )

    const evalDeepSeekPolicy = (): ProviderUsagePolicy => {
      if (!policyResolver) {
        throw new Error('Missing policy resolver')
      }
      return policyResolver('deepseek', { hasPairedViewer: false })
    }

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const projWin = openRegisteredWindow('project', 'proj-usage')
    invokeGetUI(mainWin)
    invokeGetUI(projWin)
    reconcileProviderUsage.mockClear()

    // Main hides its status bar while project window still shows it -> polling must stay enabled.
    invokeSetUI(mainWin, { statusBarVisible: false })
    expect(evalDeepSeekPolicy()).toBe('enabled')
    expect(reconcileProviderUsage).not.toHaveBeenCalled()

    // Project window hides its status bar -> no window shows it, polling disables.
    invokeSetUI(projWin, { statusBarVisible: false })
    expect(evalDeepSeekPolicy()).toBe('disabled')
    expect(reconcileProviderUsage).toHaveBeenCalledTimes(1)

    // Project window turns its status bar back on -> polling re-enables.
    invokeSetUI(projWin, { statusBarVisible: true })
    expect(evalDeepSeekPolicy()).toBe('enabled')
    expect(reconcileProviderUsage).toHaveBeenCalledTimes(2)

    // Single-workspace pop-out never renders a status bar, so closing project window disables polling.
    const wsWin = openRegisteredWindow('workspace', 'ws-no-bar')
    coordinator.ui.seed('ws-no-bar', { statusBarVisible: true })
    projWin.destroyed = true
    projWin.emit('closed')
    expect(evalDeepSeekPolicy()).toBe('disabled')
    expect(reconcileProviderUsage).toHaveBeenCalledTimes(3)

    wsWin.destroyed = true
    wsWin.emit('closed')
    unsubscribeSync()
    coordinator.dispose()
  })

  it('persists and restores each window’s own chrome state across relaunch without altering main persistence', async () => {
    const store = createFakeStore()

    const session1 = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await session1.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session1.ui })

    const main1 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const projA1 = openRegisteredWindow('project', 'proj-a')
    const wsB1 = openRegisteredWindow('workspace', 'ws-b')
    const bot1 = openRegisteredWindow('bot', 'bot-c')

    invokeGetUI(main1)
    invokeGetUI(projA1)
    invokeGetUI(wsB1)
    invokeGetUI(bot1)

    invokeSetUI(main1, {
      rightSidebarOpen: false,
      rightSidebarWidth: 320,
      rightSidebarTab: 'explorer',
      sidebarOpen: true,
      sidebarWidth: 260,
      activityBarPosition: 'top',
      statusBarVisible: true,
      uiZoomLevel: 0.5,
      editorFontZoomLevel: 1,
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, compactRows: true, hideBotChats: true }
    })
    invokeSetUI(bot1, {
      botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, compactRows: true, hideBotChats: false }
    })
    invokeSetUI(projA1, {
      rightSidebarOpen: true,
      rightSidebarWidth: 480,
      rightSidebarTab: 'source-control',
      sidebarOpen: false,
      sidebarWidth: 360,
      activityBarPosition: 'side',
      statusBarVisible: false,
      uiZoomLevel: 2,
      editorFontZoomLevel: 4,
      nativeChatFontSize: 18,
      markdownTocPanelWidth: 300,
      combinedDiffFileTreeWidth: 340,
      groupBy: 'pr-status',
      sortBy: 'name',
      collapsedGroups: ['lineage:folder:bot-a'],
      botChatFolds: { 'local\u0000bot-a\u0000chat-home': 'open' },
      hideSleepingWorkspaces: true
    })
    invokeSetUI(wsB1, {
      rightSidebarOpen: false,
      rightSidebarWidth: 295,
      rightSidebarTab: 'checks',
      activityBarPosition: 'top',
      uiZoomLevel: -1,
      editorFontZoomLevel: -2,
      nativeChatFontSize: 15,
      markdownTocPanelWidth: 210,
      groupBy: 'none',
      hideDetachedHeadWorkspaces: true
    })

    session1.freezeAndFlushForQuit()
    session1.dispose()
    resetAppWindowRegistryForTests()

    const session2 = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5,
      yieldAfterPaint: () => Promise.resolve()
    })
    await session2.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session2.ui })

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
    session2.registerSecondaryWindowOpener('bot', (planned) => {
      const win = openRegisteredWindow('bot', planned.windowKey)
      restoredByKey.set(planned.windowKey, win)
      return asBrowserWindow(win)
    })

    const main2 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const restoreResult = await session2.restoreSecondaryWindowsAfterPrimary(asBrowserWindow(main2))
    expect(restoreResult.restoredKeys).toEqual(['proj-a', 'bot-c', 'ws-b'])

    const mainUI = invokeGetUI(main2)
    const projAUI = invokeGetUI(restoredByKey.get('proj-a')!)
    const wsBUI = invokeGetUI(restoredByKey.get('ws-b')!)

    expect(mainUI.rightSidebarOpen).toBe(false)
    expect(mainUI.rightSidebarWidth).toBe(320)
    expect(mainUI.rightSidebarTab).toBe('explorer')
    expect(mainUI.sidebarOpen).toBe(true)
    expect(mainUI.sidebarWidth).toBe(260)
    expect(mainUI.activityBarPosition).toBe('top')
    expect(mainUI.statusBarVisible).toBe(true)
    expect(mainUI.uiZoomLevel).toBe(0.5)
    expect(mainUI.editorFontZoomLevel).toBe(1)
    expect(mainUI.nativeChatFontSize).toBeUndefined()
    expect(mainUI.groupBy).toBe('repo')
    expect(mainUI.sortBy).toBe('recent')
    expect(mainUI.collapsedGroups).toEqual([])
    expect(mainUI.botChatFolds).toEqual({})
    expect(mainUI.hideSleepingWorkspaces).toBe(false)
    expect(mainUI.botSidebarView).toMatchObject({ compactRows: true, hideBotChats: true })
    expect(invokeGetUI(restoredByKey.get('bot-c')!).botSidebarView).toMatchObject({
      compactRows: true,
      hideBotChats: false
    })

    expect(projAUI.rightSidebarOpen).toBe(true)
    expect(projAUI.rightSidebarWidth).toBe(480)
    expect(projAUI.rightSidebarTab).toBe('source-control')
    expect(projAUI.sidebarOpen).toBe(false)
    expect(projAUI.sidebarWidth).toBe(360)
    expect(projAUI.activityBarPosition).toBe('side')
    expect(projAUI.statusBarVisible).toBe(false)
    expect(projAUI.uiZoomLevel).toBe(2)
    expect(projAUI.editorFontZoomLevel).toBe(4)
    expect(projAUI.nativeChatFontSize).toBe(18)
    expect(projAUI.markdownTocPanelWidth).toBe(300)
    expect(projAUI.combinedDiffFileTreeWidth).toBe(340)
    expect(projAUI.groupBy).toBe('pr-status')
    expect(projAUI.sortBy).toBe('name')
    expect(projAUI.collapsedGroups).toEqual(['lineage:folder:bot-a'])
    expect(projAUI.botChatFolds).toEqual({ 'local\u0000bot-a\u0000chat-home': 'open' })
    expect(projAUI.hideSleepingWorkspaces).toBe(true)

    expect(wsBUI.rightSidebarOpen).toBe(false)
    expect(wsBUI.rightSidebarWidth).toBe(295)
    expect(wsBUI.rightSidebarTab).toBe('checks')
    expect(wsBUI.activityBarPosition).toBe('top')
    expect(wsBUI.uiZoomLevel).toBe(-1)
    expect(wsBUI.editorFontZoomLevel).toBe(-2)
    expect(wsBUI.nativeChatFontSize).toBe(15)
    expect(wsBUI.markdownTocPanelWidth).toBe(210)
    expect(wsBUI.groupBy).toBe('none')
    expect(wsBUI.hideDetachedHeadWorkspaces).toBe(true)

    session2.dispose()
  })

  it('re-applies browser guest page zoom only for the secondary window whose uiZoomLevel changed', async () => {
    configureBrowserSiteDisplayStore(profileDir)
    const store = createFakeStore()
    const coordinator = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await coordinator.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: coordinator.ui })

    const mainWin = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const secondaryWin = openRegisteredWindow('workspace', 'ws-browser-zoom')
    invokeGetUI(mainWin)
    invokeGetUI(secondaryWin)

    class FakeBrowserGuest extends EventEmitter {
      readonly id = nextWebContentsId++
      zoomLevel = 0
      zoomMode = 'default'
      constructor(
        readonly hostWebContents: FakeWebContents,
        private readonly url: string
      ) {
        super()
      }
      isDestroyed = (): boolean => false
      getURL = (): string => this.url
      getZoomLevel = (): number => this.zoomLevel
      setZoomLevel = (level: number): void => {
        this.zoomLevel = level
      }
      setZoomMode = (mode: string): void => {
        this.zoomMode = mode
      }
    }

    const secondaryGuest = new FakeBrowserGuest(
      secondaryWin.webContents,
      'https://example.com/docs'
    )
    const mainGuest = new FakeBrowserGuest(mainWin.webContents, 'https://other.example.com/')

    try {
      browserSiteDisplayController.onGuestRegistered(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserGuest implements the WebContents surface used by BrowserSiteDisplayController zoom tracking
        secondaryGuest as unknown as Electron.WebContents,
        'default'
      )
      browserSiteDisplayController.onGuestRegistered(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeBrowserGuest implements the WebContents surface used by BrowserSiteDisplayController zoom tracking
        mainGuest as unknown as Electron.WebContents,
        'default'
      )

      // Give the secondary window's browser page its own saved site zoom (110%).
      const savedSiteZoom = browserSiteDisplayController.zoomPage(
        secondaryGuest.id,
        'in'
      )?.zoomLevel
      expect(savedSiteZoom).toBeCloseTo(Math.log(1.1) / Math.log(1.2), 6)
      expect(secondaryGuest.getZoomLevel()).toBe(savedSiteZoom)

      // Simulate Electron copying the secondary window's UI zoom onto its embedded webview,
      // while main's guest carries an unrelated live zoom that must not be touched.
      secondaryGuest.setZoomLevel(2)
      mainGuest.setZoomLevel(1.5)

      invokeSetUI(secondaryWin, { uiZoomLevel: 2 })

      expect(secondaryGuest.getZoomLevel()).toBe(savedSiteZoom)
      expect(mainGuest.getZoomLevel()).toBe(1.5)
    } finally {
      browserSiteDisplayController.onGuestRetired(secondaryGuest.id)
      browserSiteDisplayController.onGuestRetired(mainGuest.id)
      coordinator.dispose()
    }
  })

  it('starts tab pop-outs with both sidebars hidden, isolates and persists per-window toggles, and leaves other kinds unchanged', async () => {
    const store = createFakeStore({ sidebarOpen: true, rightSidebarOpen: true })
    const session1 = new AppWindowListCoordinator({ saveDebounceMs: 10 })
    await session1.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session1.ui })

    const main1 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const proj1 = openRegisteredWindow('project', 'proj-unchanged')
    const ws1 = openRegisteredWindow('workspace', 'ws-unchanged')
    const bot1 = openRegisteredWindow('bot', 'bot-unchanged')
    const tab1 = openRegisteredWindow('tab', 'tab-1')
    const tab2 = openRegisteredWindow('tab', 'tab-2')

    const wide = SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH + 100
    const narrow = SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH - 100
    const inheritedBothOpen = { sidebarOpen: true, rightSidebarOpen: true }

    // Project, workspace, and bot windows keep their existing initial sidebar rules.
    for (const kind of ['project', 'workspace', 'bot'] as const) {
      expect(resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, wide, kind)).toMatchObject({
        sidebarOpen: true,
        rightSidebarOpen: true
      })
      expect(resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, narrow, kind)).toMatchObject({
        sidebarOpen: true,
        rightSidebarOpen: false
      })
    }

    // Tab pop-outs always start with both sidebars hidden, even at wide widths.
    const tabSeed = resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, wide, 'tab')
    expect(tabSeed).toMatchObject({ sidebarOpen: false, rightSidebarOpen: false })

    session1.ui.seed(
      'proj-unchanged',
      resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, wide, 'project')
    )
    session1.ui.seed(
      'ws-unchanged',
      resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, wide, 'workspace')
    )
    session1.ui.seed(
      'bot-unchanged',
      resolveInitialSecondaryWindowChromeUI(inheritedBothOpen, wide, 'bot')
    )
    session1.ui.seed('tab-1', tabSeed)
    // tab-2 intentionally omits pre-seeding to verify the ui:get fallback path also defaults tab sidebars hidden.

    expect(invokeGetUI(main1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: true })
    expect(invokeGetUI(proj1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: true })
    expect(invokeGetUI(ws1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: true })
    expect(invokeGetUI(bot1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: true })
    expect(invokeGetUI(tab1)).toMatchObject({ sidebarOpen: false, rightSidebarOpen: false })
    expect(invokeGetUI(tab2)).toMatchObject({ sidebarOpen: false, rightSidebarOpen: false })

    // Toggling sidebars in tab-1 stays isolated to tab-1.
    invokeSetUI(tab1, { sidebarOpen: true })
    expect(invokeGetUI(tab1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: false })
    expect(invokeGetUI(tab2)).toMatchObject({ sidebarOpen: false, rightSidebarOpen: false })
    expect(invokeGetUI(main1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: true })

    invokeSetUI(tab2, { rightSidebarOpen: true })
    expect(invokeGetUI(tab1)).toMatchObject({ sidebarOpen: true, rightSidebarOpen: false })
    expect(invokeGetUI(tab2)).toMatchObject({ sidebarOpen: false, rightSidebarOpen: true })

    // No remembering across pop-outs: a brand-new tab popped out after toggling sidebars on still starts hidden.
    const tab3 = openRegisteredWindow('tab', 'tab-3')
    session1.ui.seed(
      'tab-3',
      resolveInitialSecondaryWindowChromeUI(
        {
          sidebarOpen: invokeGetUI(tab1).sidebarOpen,
          rightSidebarOpen: invokeGetUI(tab2).rightSidebarOpen
        },
        wide,
        'tab'
      )
    )
    expect(invokeGetUI(tab3)).toMatchObject({ sidebarOpen: false, rightSidebarOpen: false })

    // Persist and restore across restart: each tab window keeps its own sidebar state.
    session1.freezeAndFlushForQuit()
    session1.dispose()
    resetAppWindowRegistryForTests()

    const session2 = new AppWindowListCoordinator({
      saveDebounceMs: 10,
      firstPaintFallbackMs: 5,
      yieldAfterPaint: () => Promise.resolve()
    })
    await session2.initialize(profileDir)
    registerUIHandlers(store, { windowUIStore: session2.ui })

    const restoredByKey = new Map<string, FakeBrowserWindow>()
    for (const kind of ['project', 'workspace', 'bot', 'tab'] as const) {
      session2.registerSecondaryWindowOpener(kind, (planned) => {
        const win = openRegisteredWindow(kind, planned.windowKey)
        restoredByKey.set(planned.windowKey, win)
        return asBrowserWindow(win)
      })
    }

    const main2 = openRegisteredWindow('main', MAIN_WINDOW_KEY)
    const restoreResult = await session2.restoreSecondaryWindowsAfterPrimary(asBrowserWindow(main2))
    expect(restoreResult.restoredKeys).toEqual(
      expect.arrayContaining([
        'proj-unchanged',
        'ws-unchanged',
        'bot-unchanged',
        'tab-1',
        'tab-2',
        'tab-3'
      ])
    )

    expect(invokeGetUI(restoredByKey.get('proj-unchanged')!)).toMatchObject({
      sidebarOpen: true,
      rightSidebarOpen: true
    })
    expect(invokeGetUI(restoredByKey.get('ws-unchanged')!)).toMatchObject({
      sidebarOpen: true,
      rightSidebarOpen: true
    })
    expect(invokeGetUI(restoredByKey.get('bot-unchanged')!)).toMatchObject({
      sidebarOpen: true,
      rightSidebarOpen: true
    })
    expect(invokeGetUI(restoredByKey.get('tab-1')!)).toMatchObject({
      sidebarOpen: true,
      rightSidebarOpen: false
    })
    expect(invokeGetUI(restoredByKey.get('tab-2')!)).toMatchObject({
      sidebarOpen: false,
      rightSidebarOpen: true
    })
    expect(invokeGetUI(restoredByKey.get('tab-3')!)).toMatchObject({
      sidebarOpen: false,
      rightSidebarOpen: false
    })

    session2.dispose()
  })
})
