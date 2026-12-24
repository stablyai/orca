import { EventEmitter } from 'node:events'
import * as fsPromises from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultSettings,
  getDefaultUIState,
  getDefaultWorkspaceSession
} from '../../shared/orca-profiles/constants'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'

const mocks = vi.hoisted(() => {
  const browserWindows: {
    isDestroyed: () => boolean
    webContents: { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  }[] = []
  const nativeTheme: { themeSource: string } = { themeSource: 'system' }
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    browserWindows,
    nativeTheme,
    rebuildAppMenu: vi.fn(),
    scheduleRebuildAppMenu: vi.fn(),
    rebuildSystemTrayMenu: vi.fn(),
    setMainUiLanguage: vi.fn(async () => {})
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      mocks.ipcHandles.set(ch, fn)
    }),
    on: vi.fn(),
    removeHandler: vi.fn((ch: string) => {
      mocks.ipcHandles.delete(ch)
    }),
    removeAllListeners: vi.fn()
  },
  BrowserWindow: {
    fromWebContents: () => null,
    getAllWindows: () => mocks.browserWindows
  },
  webContents: { fromId: () => null },
  nativeTheme: mocks.nativeTheme,
  shell: { trashItem: vi.fn(async () => {}) }
}))
vi.mock('../menu/register-app-menu', () => ({ rebuildAppMenu: mocks.rebuildAppMenu }))
vi.mock('../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: mocks.scheduleRebuildAppMenu
}))
vi.mock('../tray/system-tray', () => ({ rebuildSystemTrayMenu: mocks.rebuildSystemTrayMenu }))
vi.mock('../i18n/main-i18n', () => ({ setMainUiLanguage: mocks.setMainUiLanguage }))

import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../shared/backend/backend-runtime-contract'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import {
  installBackendNativeSettingsEffects,
  registerBackendUiChromeBridge
} from '../ipc/runtime-client/backend-ui-chrome-bridge'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { WindowListMetadataStore } from '../window/window-list/window-list-metadata'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendDesktopStateIpcHandlers } from './backend-desktop-state-ipc-registration'

function makeWindow(id: number, kind: 'main' | 'workspace' | 'tab', windowKey: string) {
  const emitter = new EventEmitter()
  const mainFrame = { id: `frame-${id}` }
  const webContents = {
    id,
    mainFrame,
    isDestroyed: () => false,
    send: vi.fn(),
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    listenerCount: emitter.listenerCount.bind(emitter)
  }
  const win = {
    id,
    webContents,
    isDestroyed: () => false,
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn()
  }
  mocks.browserWindows.push(win)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry only reads webContents and window lifecycle hooks.
  registerAppWindow(win as unknown as Parameters<typeof registerAppWindow>[0], {
    kind,
    windowKey,
    restore: 'window-list'
  })
  return { win, webContents, event: { sender: webContents, senderFrame: mainFrame } }
}

function makeFakeStore() {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    telemetry: { installId: 'test-install', optedIn: null, existedBeforeTelemetryRelease: true }
  }
  let ui: PersistedUIState = { ...getDefaultUIState(), sidebarOpen: true, rightSidebarOpen: true }
  let onboarding = getDefaultPersistedState('/tmp').onboarding
  let session = { ...getDefaultWorkspaceSession(), activeWorktreeId: 'wt-1' }
  let githubCache: PersistedState['githubCache'] = { pr: {}, issue: {} }
  const settingsListeners = new Set<
    (u: Partial<GlobalSettings>, s: GlobalSettings, origin?: number) => void
  >()
  const uiListeners = new Set<(next: PersistedUIState) => void>()
  const fake = {
    getSettings: () => settings,
    updateSettings: (
      updates: Partial<GlobalSettings>,
      opts?: { notifyListeners?: boolean; originWebContentsId?: number }
    ) => {
      settings = { ...settings, ...updates }
      if (opts?.notifyListeners) {
        for (const fn of settingsListeners) {
          fn(updates, settings, opts.originWebContentsId)
        }
      }
      return settings
    },
    onSettingsChanged: (
      fn: (u: Partial<GlobalSettings>, s: GlobalSettings, origin?: number) => void
    ) => {
      settingsListeners.add(fn)
      return () => settingsListeners.delete(fn)
    },
    getUI: () => ({ ...ui }),
    updateUI: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
      for (const fn of uiListeners) {
        fn({ ...ui })
      }
    },
    onUIChanged: (fn: (next: PersistedUIState) => void) => {
      uiListeners.add(fn)
      return () => uiListeners.delete(fn)
    },
    recordFeatureInteraction: vi.fn(() => true),
    getOnboarding: () => onboarding,
    updateOnboarding: (updates: Partial<typeof onboarding>) => {
      onboarding = { ...onboarding, ...updates }
      return onboarding
    },
    getChatUiLaunchTipVariant: () => 'chat-ui-off' as const,
    getFeatureTipsSeenIds: () => [],
    getWorkspaceSession: () => session,
    setWorkspaceSession: (next: typeof session) => {
      session = next
    },
    patchWorkspaceSession: (patch: Partial<typeof session>) => {
      session = { ...session, ...patch }
    },
    getWorkspaceSessionHostIds: () => ['local'],
    flushPendingOrThrowAsync: vi.fn(async () => {}),
    getGitHubCache: () => githubCache,
    setGitHubCache: (next: PersistedState['githubCache']) => {
      githubCache = next
    },
    getRepos: () => [],
    getSshTargets: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double implements the Store methods exercised by desktop-state IPC handlers.
  return fake as unknown as Store
}

describe('backend desktop-state IPC registration and main UI chrome bridge', () => {
  let userDataPath: string

  beforeEach(() => {
    mocks.ipcHandles.clear()
    mocks.browserWindows.length = 0
    mocks.nativeTheme.themeSource = 'system'
    mocks.rebuildAppMenu.mockReset()
    mocks.scheduleRebuildAppMenu.mockReset()
    mocks.rebuildSystemTrayMenu.mockReset()
    mocks.setMainUiLanguage.mockReset()
    resetAppWindowRegistryForTests()
    for (const k of 'CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION DO_NOT_TRACK ORCA_TELEMETRY_DISABLED'.split(
      ' '
    )) {
      vi.stubEnv(k, '')
    }
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-desktop-state-ipc-'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetAppWindowRegistryForTests()
    rmSync(userDataPath, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  function setupHarness() {
    const store = makeFakeStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal runtime double for session/UI handlers.
    const runtime = {} as OrcaRuntimeService
    const host = createBackendCoreIpcHost()
    const runtimeForwarder = createBackendRuntimeForwarder({ callRuntimeControl: vi.fn() })
    const coreForwarder = createBackendCoreIpcForwarder(
      {
        callRuntimeControl: async (method, params, signal) => {
          const parsed =
            method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
              ? BackendRuntimeControlInvokeParamsSchema.parse(params)
              : (expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD),
                BackendRuntimeCoreIpcInvokeParamsSchema.parse(params))
          return host.invoke(parsed, signal ?? new AbortController().signal)
        }
      },
      { trackSender: () => {}, getBackendIncarnation: () => 'inc-1' }
    )
    const disposeBackend = registerBackendDesktopStateIpcHandlers({
      registrar: host.registrar,
      userDataPath,
      runtime,
      store,
      hasLiveDesktopRenderer: () => host.syntheticSenderCount() > 0,
      hostSend: (senderId, channel, args) =>
        runtimeForwarder
          .handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
            op: 'send',
            senderId,
            channel,
            args
          })
          .then(() => {})
    })
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp')
    const windowUIStore = new WindowListMetadataStore()
    coreForwarder.register()
    const disposeUiBridge = registerBackendUiChromeBridge({
      coreIpcForwarder: coreForwarder,
      nativeSettings,
      windowUIStore
    })
    const disposeSettingsEffects = installBackendNativeSettingsEffects(nativeSettings)
    return {
      store,
      host,
      nativeSettings,
      windowUIStore,
      invoke: (ch: string, event: unknown, ...args: unknown[]) =>
        mocks.ipcHandles.get(ch)!(event, ...args),
      dispose: () => {
        disposeSettingsEffects()
        disposeUiBridge()
        coreForwarder.dispose()
        runtimeForwarder.dispose()
        disposeBackend()
        host.dispose()
      }
    }
  }

  it('serializes distinct server edits and publishes the committed IDs to both callers', async () => {
    const h = setupHarness()
    const main = makeWindow(10, 'main', MAIN_WINDOW_KEY)
    const peer = makeWindow(20, 'workspace', 'ws-peer')
    try {
      h.store.updateSettings({ pairedRuntimeDirectServerIds: ['existing'], theme: 'dark' })
      const edit = (caller: typeof main, environmentId: string, direct: boolean) =>
        h.invoke('settings:set-paired-runtime-direct', caller.event, { environmentId, direct })
      await Promise.all([edit(main, 'a', true), edit(peer, 'b', true)])
      await edit(main, 'existing', false)
      const saved = await h.invoke('settings:get', peer.event)
      expect(saved).toMatchObject({ pairedRuntimeDirectServerIds: ['a', 'b'], theme: 'dark' })
      for (const caller of [main, peer]) {
        const publications = caller.webContents.send.mock.calls
          .filter(([channel]) => channel === 'settings:changed')
          .map(([, patch]) => patch)
        expect(publications).toEqual([
          { pairedRuntimeDirectServerIds: ['existing', 'a'] },
          { pairedRuntimeDirectServerIds: ['existing', 'a', 'b'] },
          { pairedRuntimeDirectServerIds: ['a', 'b'] }
        ])
      }
    } finally {
      h.dispose()
    }
  })

  it('round-trips session, settings, cache, ui, and onboarding through BackendCoreIpcHost with zero Store on main', async () => {
    const h = setupHarness()
    const mainWin = makeWindow(10, 'main', MAIN_WINDOW_KEY)
    const peerWin = makeWindow(20, 'workspace', 'ws-peer')
    try {
      await expect(h.invoke('session:get', mainWin.event)).resolves.toMatchObject({
        activeWorktreeId: 'wt-1'
      })
      await expect(h.invoke('session:list-host-ids', mainWin.event)).resolves.toEqual(['local'])
      await expect(h.invoke('onboarding:get', mainWin.event)).resolves.toEqual(
        getDefaultPersistedState('/tmp').onboarding
      )
      await expect(
        h.invoke('onboarding:update', mainWin.event, { lastCompletedStep: 1 })
      ).resolves.toMatchObject({ lastCompletedStep: 1 })
      await expect(h.invoke('onboarding:getChatUiLaunchTipVariant', mainWin.event)).resolves.toBe(
        'none'
      )

      const updatedSettings = await h.invoke('settings:set', mainWin.event, { theme: 'dark' })
      expect(updatedSettings).toMatchObject({ theme: 'dark' })
      await expect(h.invoke('settings:get', peerWin.event)).resolves.toMatchObject({
        theme: 'dark'
      })
      // Origin window is skipped for settings:changed, while peer window receives it.
      expect(mainWin.webContents.send).not.toHaveBeenCalledWith('settings:changed', {
        theme: 'dark'
      })
      expect(peerWin.webContents.send).toHaveBeenCalledWith('settings:changed', { theme: 'dark' })

      // Native settings snapshot triggers Electron-native side effects on main.
      h.nativeSettings.applySettings({
        ...h.nativeSettings.getSettings(),
        theme: 'dark',
        showTasksButton: false,
        uiLanguage: 'es'
      })
      expect(mocks.nativeTheme.themeSource).toBe('dark')
      expect(mocks.rebuildAppMenu).toHaveBeenCalled()
      expect(mocks.setMainUiLanguage).toHaveBeenCalledWith('es')

      await h.invoke('cache:setGitHub', mainWin.event, {
        cache: { pr: { k: { data: null, fetchedAt: 123 } }, issue: {} }
      })
      await expect(h.invoke('cache:getGitHub', mainWin.event)).resolves.toMatchObject({
        pr: { k: { data: null, fetchedAt: 123 } }
      })
      await expect(h.invoke('ui:getJiraQuickFilters', mainWin.event)).resolves.toBeDefined()
    } finally {
      h.dispose()
    }
  })

  it('overlays secondary-window chrome on ui:get, ui:set, and ui:stateChanged without leaking per-window fields', async () => {
    const h = setupHarness()
    const mainWin = makeWindow(30, 'main', MAIN_WINDOW_KEY)
    const tabWin = makeWindow(31, 'tab', 'tab-1')
    try {
      await expect(h.invoke('ui:get', mainWin.event)).resolves.toMatchObject({ sidebarOpen: true })
      await expect(h.invoke('ui:get', tabWin.event)).resolves.toMatchObject({
        sidebarOpen: false,
        rightSidebarOpen: false
      })

      // Per-window write on secondary updates local chrome only and rebuilds menu on statusBarVisible.
      await h.invoke('ui:set', tabWin.event, { sidebarOpen: true, statusBarVisible: false })
      expect(mocks.scheduleRebuildAppMenu).toHaveBeenCalledTimes(1)
      expect(h.store.getUI().statusBarVisible).toBe(true)
      await expect(h.invoke('ui:get', tabWin.event)).resolves.toMatchObject({
        statusBarVisible: false
      })

      // Mixed write updates secondary chrome first and broadcasts shared change preserving secondary chrome.
      mainWin.webContents.send.mockClear()
      tabWin.webContents.send.mockClear()
      await h.invoke('ui:set', tabWin.event, {
        rightSidebarOpen: true,
        hidePoppedOutWorkspaces: true
      })
      expect(h.store.getUI().hidePoppedOutWorkspaces).toBe(true)
      expect(h.store.getUI().rightSidebarOpen).toBe(true)
      expect(mainWin.webContents.send).toHaveBeenCalledWith(
        'ui:stateChanged',
        expect.objectContaining({ hidePoppedOutWorkspaces: true, statusBarVisible: true })
      )
      expect(tabWin.webContents.send).toHaveBeenCalledWith(
        'ui:stateChanged',
        expect.objectContaining({
          hidePoppedOutWorkspaces: true,
          statusBarVisible: false,
          rightSidebarOpen: true
        })
      )

      // Main-only chrome write skips secondary broadcast and preserves main-owned projection keys.
      await h.nativeSettings.requestCoreWrite({
        kind: 'ui',
        updates: { trayMinimizeNoticeShown: true, lastUpdateCheckAt: 4242 }
      })
      tabWin.webContents.send.mockClear()
      await h.invoke('ui:set', mainWin.event, { sidebarOpen: false })
      expect(tabWin.webContents.send).not.toHaveBeenCalled()
      expect(h.nativeSettings.getUI()).toMatchObject({
        sidebarOpen: false,
        trayMinimizeNoticeShown: true,
        lastUpdateCheckAt: 4242
      })
    } finally {
      h.dispose()
    }
  })

  it('does zero extra disk reads and leaks zero sender listeners from N=10 to 10N=100 settings:get calls', async () => {
    const h = setupHarness()
    const mainWin = makeWindow(40, 'main', MAIN_WINDOW_KEY)
    const listenersBefore = mainWin.webContents.listenerCount('destroyed')
    const readFileSpy = vi.spyOn(fsPromises, 'readFile')
    try {
      for (let i = 0; i < 10; i++) {
        await h.invoke('settings:get', mainWin.event)
      }
      const listenersAt10 = mainWin.webContents.listenerCount('destroyed')
      const readsAt10 = readFileSpy.mock.calls.length

      for (let i = 0; i < 100; i++) {
        await h.invoke('settings:get', mainWin.event)
      }
      expect(readFileSpy.mock.calls.length - readsAt10).toBe(0)
      expect(listenersAt10).toBe(listenersBefore)
      expect(mainWin.webContents.listenerCount('destroyed')).toBe(listenersBefore)
    } finally {
      h.dispose()
    }
  })
})
