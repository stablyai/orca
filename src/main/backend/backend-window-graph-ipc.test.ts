import { EventEmitter } from 'node:events'
import * as fsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'

const mocks = vi.hoisted(() => {
  const browserWindows: {
    id: number
    isDestroyed: () => boolean
    webContents: { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  }[] = []
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    browserWindows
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
  shell: { trashItem: vi.fn(async () => {}) }
}))

import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeCoreIpcNotifyParamsSchema
} from '../../shared/backend/backend-runtime-contract'
import type { MobileProjectSectionCatalog } from '../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { installBackendWindowGraphLifecycle } from '../ipc/runtime-client/backend-window-graph-lifecycle'
import { publishHeadlessRuntimeGraph } from '../runtime/session-graph/headless-runtime-graph'
import { readMobileProjectSectionsWithWindow } from '../runtime/sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { registerBoundPty } from '../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { storeOf } from '../runtime/terminal/layout/profile-session-store.test-fixture'
import {
  isProfileStateSaveDelayed,
  reportProfileStateSaveDelay
} from '../startup/profile-startup/profile-state-save-delay'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendWindowGraphIpcHandlers } from './backend-window-graph-ipc-registration'

const WORKTREE_B = 'repo-1::/workspace-b'
const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'

function createRealRuntime() {
  const fixture = setupLayoutOwnerRuntime()
  const { runtime } = fixture
  registerBoundPty(runtime, 'pty-a', WORKTREE_A, null, { tabId: TAB_A, leafId: LEAF_A })
  registerBoundPty(runtime, 'pty-b', WORKTREE_B, null, { tabId: TAB_B, leafId: LEAF_B })
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession!('local')!
  store.setWorkspaceSession!(
    {
      ...session,
      tabGroups: {
        ...session.tabGroups,
        [WORKTREE_A]: [
          { id: 'group-a1', worktreeId: WORKTREE_A, activeTabId: TAB_A, tabOrder: [TAB_A] }
        ],
        [WORKTREE_B]: [
          { id: 'group-b1', worktreeId: WORKTREE_B, activeTabId: TAB_B, tabOrder: [TAB_B] }
        ]
      }
    },
    'local'
  )
  return runtime
}

function expectLiveLeaf(
  runtime: ReturnType<typeof createRealRuntime>,
  tabId: string,
  leafId: string,
  ptyId: string
): void {
  const leaf = runtime.leafRecord(tabId, leafId)
  expect(leaf).toBeDefined()
  expect(leaf?.ptyId).toBe(ptyId)
  expect(leaf?.parked).toBeUndefined()
}

function makeFakeWindow(
  id: number,
  kind: 'main' | 'workspace' | 'bot' | 'dashboard',
  windowKey: string
) {
  const wcEmitter = new EventEmitter()
  const winEmitter = new EventEmitter()
  const mainFrame = { id: `frame-${id}` }
  let loading = false
  let destroyed = false
  const webContents = {
    id: id * 10,
    mainFrame,
    isDestroyed: () => destroyed,
    getURL: () => 'http://localhost:5173/index.html',
    isLoadingMainFrame: () => loading,
    setLoading: (next: boolean) => {
      loading = next
    },
    send: vi.fn(),
    on: wcEmitter.on.bind(wcEmitter),
    once: wcEmitter.once.bind(wcEmitter),
    off: wcEmitter.off.bind(wcEmitter),
    removeListener: wcEmitter.removeListener.bind(wcEmitter),
    emit: wcEmitter.emit.bind(wcEmitter),
    listenerCount: wcEmitter.listenerCount.bind(wcEmitter)
  }
  const win = {
    id,
    webContents,
    isDestroyed: () => destroyed,
    isFocused: () => true,
    on: winEmitter.on.bind(winEmitter),
    once: winEmitter.once.bind(winEmitter),
    off: winEmitter.off.bind(winEmitter),
    emit: winEmitter.emit.bind(winEmitter),
    closeNow: () => {
      destroyed = true
      winEmitter.emit('closed')
    }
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

function createHarness(initialRuntime = createRealRuntime()) {
  let runtime = initialRuntime
  let coreHost = createBackendCoreIpcHost()
  let disposeBackend = registerBackendWindowGraphIpcHandlers({
    registrar: coreHost.registrar,
    runtime
  })
  const control = {
    callRuntimeControl: async (method: string, params: unknown, signal?: AbortSignal) => {
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreHost.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD) {
        coreHost.notify(BackendRuntimeCoreIpcNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreHost.invoke(
          BackendRuntimeControlInvokeParamsSchema.parse(params),
          signal ?? new AbortController().signal
        )
      }
      expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD)
      return coreHost.invoke(
        BackendRuntimeCoreIpcInvokeParamsSchema.parse(params),
        signal ?? new AbortController().signal
      )
    }
  }
  const runtimeForwarder = createBackendRuntimeForwarder(control)
  const coreForwarder = createBackendCoreIpcForwarder(control, {
    trackSender: () => {},
    getBackendIncarnation: () => 'inc-1'
  })
  coreForwarder.register()
  const lifecycle = installBackendWindowGraphLifecycle(control)
  lifecycle.connectionChanged(true)

  return {
    get runtime() {
      return runtime
    },
    get coreHost() {
      return coreHost
    },
    runtimeForwarder,
    lifecycle,
    invoke: (channel: string, event: unknown, ...args: unknown[]) =>
      mocks.ipcHandles.get(channel)!(event, ...args),
    notifyBackend: (channel: string, args: unknown[]) =>
      coreHost.notify(
        BackendRuntimeControlNotifyParamsSchema.parse({ channel, senderId: 0, args })
      ),
    restartBackend: (nextRuntime = createRealRuntime()) => {
      lifecycle.connectionChanged(false)
      disposeBackend()
      coreHost.dispose()
      runtime = nextRuntime
      coreHost = createBackendCoreIpcHost()
      disposeBackend = registerBackendWindowGraphIpcHandlers({
        registrar: coreHost.registrar,
        runtime
      })
      publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
      lifecycle.connectionChanged(true)
      return runtime
    },
    dispose: () => {
      lifecycle.dispose()
      coreForwarder.dispose()
      runtimeForwarder.dispose()
      disposeBackend()
      coreHost.dispose()
    }
  }
}

describe('backend window-graph lifecycle, runtime status IPC, and profileSaveDelay push', () => {
  beforeEach(() => {
    mocks.ipcHandles.clear()
    mocks.browserWindows.length = 0
    resetAppWindowRegistryForTests()
    reportProfileStateSaveDelay(false)
  })

  afterEach(() => {
    reportProfileStateSaveDelay(false)
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('promotes temporary desktop headless readiness without latching servesHeadlessGraph and serves all 7 runtime channels', async () => {
    const permanentHeadless = createRealRuntime()
    publishHeadlessRuntimeGraph(permanentHeadless)
    expect(permanentHeadless.servesWithoutWindow()).toBe(true)
    expect(permanentHeadless.getMobileDisplayMode('pty-a')).toBe('desktop')

    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    expect(runtime.servesWithoutWindow()).toBe(false)
    expect(runtime.getMobileDisplayMode('pty-a')).toBe('auto')

    const h = createHarness(runtime)
    const notifyReposSpy = vi.spyOn(runtime, 'notifyReposChangedForRemoteClients')
    const mainWin = makeFakeWindow(11, 'main', MAIN_WINDOW_KEY)
    const companionWin = makeFakeWindow(12, 'dashboard', 'dashboard')
    const catalog: MobileProjectSectionCatalog = {
      repos: [{ id: 'repo-1', displayName: 'repo', path: '/workspace', badgeColor: 'blue' }],
      projects: [{ id: 'proj-1', displayName: 'repo' }],
      setups: [],
      projectOrderBy: 'recent'
    }
    try {
      const syncResult = await h.invoke('runtime:syncWindowGraph', mainWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-main-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Main' }],
        viewByWorkspace: { [WORKTREE_A]: { activeGroupId: 'group-a1' } },
        projectSectionCatalog: catalog
      })
      expect(syncResult).toMatchObject({
        authoritativeWindowId: 11,
        graphStatus: 'ready'
      })
      expect(runtime.servesWithoutWindow()).toBe(false)
      expect(runtime.getMobileDisplayMode('pty-a')).toBe('auto')
      expectLiveLeaf(runtime, TAB_A, LEAF_A, 'pty-a')
      expect(readMobileProjectSectionsWithWindow()).toMatchObject({
        windowId: 11,
        catalog: { projectOrderBy: 'recent' }
      })
      expect(notifyReposSpy).toHaveBeenCalled()

      // Companion windows cannot publish the desktop session graph.
      await expect(
        h.invoke('runtime:syncWindowGraph', companionWin.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-companion'
        })
      ).rejects.toThrow('full app window')

      const status = await h.invoke('runtime:getStatus', mainWin.event)
      expect(status).toMatchObject({ authoritativeWindowId: 11, graphStatus: 'ready' })

      const statusAck = await h.invoke('runtime:syncAgentStatus', mainWin.event, {
        type: 'snapshot',
        epoch: 'gen-main-1',
        seq: 1,
        rows: []
      })
      expect(statusAck).toMatchObject({ accepted: true })

      await expect(h.invoke('runtime:getClientHostedBrowserRows', mainWin.event)).resolves.toEqual(
        []
      )
      await expect(h.invoke('runtime:getBrowserRemoteViewerPages', mainWin.event)).resolves.toEqual(
        []
      )
      await expect(h.invoke('runtime:getBrowserDrivers', mainWin.event)).resolves.toEqual([])
      await expect(
        h.invoke('runtime:reclaimBrowserForDesktop', mainWin.event, { browserPageId: 'missing' })
      ).resolves.toEqual({ reclaimed: true })
    } finally {
      h.dispose()
    }
  })

  it('handles secondary-first sync and main-first visibility ordering from temporary headless readiness', async () => {
    // Secondary sync arrives before main window even opens.
    const rt1 = createRealRuntime()
    publishHeadlessRuntimeGraph(rt1, { permanentHeadless: false })
    const h1 = createHarness(rt1)
    const sec1 = makeFakeWindow(21, 'workspace', 'ws-sec-1')
    try {
      const secRes = await h1.invoke('runtime:syncWindowGraph', sec1.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-sec-1',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }]
      })
      expect(secRes).toMatchObject({ authoritativeWindowId: 21, graphStatus: 'ready' })
      const main1 = makeFakeWindow(20, 'main', MAIN_WINDOW_KEY)
      const mainRes = await h1.invoke('runtime:syncWindowGraph', main1.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-main-2',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      expect(mainRes).toMatchObject({ graphStatus: 'ready' })
      expectLiveLeaf(rt1, TAB_A, LEAF_A, 'pty-a')
      expectLiveLeaf(rt1, TAB_B, LEAF_B, 'pty-b')
    } finally {
      h1.dispose()
    }

    // Visibility row ordering: 'bot-1' sorts before 'main', yet main attaches first as authoritative.
    resetAppWindowRegistryForTests()
    const rt2 = createRealRuntime()
    publishHeadlessRuntimeGraph(rt2, { permanentHeadless: false })
    const h2 = createHarness(rt2)
    h2.lifecycle.connectionChanged(false)
    const sec2 = makeFakeWindow(31, 'bot', 'bot-1')
    const main2 = makeFakeWindow(30, 'main', MAIN_WINDOW_KEY)
    try {
      h2.notifyBackend('window:visibility', [
        {
          live: true,
          visible: true,
          focused: true,
          battery: false,
          windows: [
            {
              windowKey: 'bot-1',
              kind: 'bot',
              rendererId: sec2.webContents.id,
              windowId: 31,
              crashed: false,
              focused: false
            },
            {
              windowKey: MAIN_WINDOW_KEY,
              kind: 'main',
              rendererId: main2.webContents.id,
              windowId: 30,
              crashed: false,
              focused: true
            }
          ]
        }
      ])
      // Secondary sends its graph first while main is already the authoritative pending promotion.
      const secFirst = await h2.invoke('runtime:syncWindowGraph', sec2.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-bot-1',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }]
      })
      expect(secFirst).toMatchObject({ authoritativeWindowId: 30, graphStatus: 'ready' })
      const mainSecond = await h2.invoke('runtime:syncWindowGraph', main2.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-main-3',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      expect(mainSecond).toMatchObject({ authoritativeWindowId: 30, graphStatus: 'ready' })
    } finally {
      h2.dispose()
    }
  })

  it('keeps reload separate from close: cancelled reload preserves live panes, close calls markGraphUnavailable', async () => {
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    const h = createHarness(runtime)
    const unavailableSpy = vi.spyOn(runtime, 'markGraphUnavailable')
    const reloadFailedSpy = vi.spyOn(runtime, 'markGraphReloadFailed')
    const mainWin = makeFakeWindow(41, 'main', MAIN_WINDOW_KEY)
    try {
      await h.invoke('runtime:syncWindowGraph', mainWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-live-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      expect(runtime.getStatus().graphStatus).toBe('ready')

      // Start a same-origin reload: marks reloading without calling markGraphUnavailable.
      mainWin.webContents.emit(
        'did-start-navigation',
        {},
        'http://localhost:5173/index.html?reload=1',
        false,
        true
      )
      expect(runtime.getStatus().graphStatus).toBe('reloading')
      expect(unavailableSpy).not.toHaveBeenCalled()
      await expect(
        h.invoke('runtime:syncWindowGraph', mainWin.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-live-1'
        })
      ).rejects.toThrow('superseded renderer generation')

      // Cancel reload: surviving document returns to ready and keeps publishing under gen-live-1.
      mainWin.webContents.emit(
        'will-navigate',
        { defaultPrevented: true },
        'http://localhost:5173/index.html?reload=1',
        false,
        true
      )
      await Promise.resolve()
      expect(runtime.getStatus().graphStatus).toBe('ready')
      expect(unavailableSpy).not.toHaveBeenCalled()
      await expect(
        h.invoke('runtime:syncWindowGraph', mainWin.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-live-1',
          mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
        })
      ).resolves.toMatchObject({ graphStatus: 'ready', authoritativeWindowId: 41 })

      // Renderer crash calls markGraphReloadFailed, not markGraphUnavailable.
      mainWin.webContents.emit('render-process-gone')
      expect(reloadFailedSpy).toHaveBeenCalledWith(41, 'renderer-process-gone')
      expect(unavailableSpy).not.toHaveBeenCalled()

      // Actual window close calls markGraphUnavailable and removes lifecycle listeners.
      mainWin.win.closeNow()
      expect(unavailableSpy).toHaveBeenCalledTimes(1)
      expect(unavailableSpy).toHaveBeenCalledWith(41)
      expect(mainWin.webContents.listenerCount('did-start-navigation')).toBe(0)
      expect(mainWin.webContents.listenerCount('render-process-gone')).toBe(0)
    } finally {
      h.dispose()
    }
  })

  it('accepts full graph re-send on replacement backend after restart with main attached first', async () => {
    const rt1 = createRealRuntime()
    publishHeadlessRuntimeGraph(rt1, { permanentHeadless: false })
    const h = createHarness(rt1)
    const secWin = makeFakeWindow(52, 'workspace', 'ws-restart')
    const mainWin = makeFakeWindow(51, 'main', MAIN_WINDOW_KEY)
    try {
      await h.invoke('runtime:syncWindowGraph', mainWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-before-restart',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      const rt2 = h.restartBackend()
      // Main window was re-attached first on reconnect even though secondary was registered earlier.
      const resMain = await h.invoke('runtime:syncWindowGraph', mainWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-before-restart',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }],
        viewByWorkspace: { [WORKTREE_A]: { activeGroupId: 'group-a1' } }
      })
      expect(resMain).toMatchObject({ authoritativeWindowId: 51, graphStatus: 'ready' })
      expect(rt2.servesWithoutWindow()).toBe(false)
      const resSec = await h.invoke('runtime:syncWindowGraph', secWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-sec-restart',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }]
      })
      expect(resSec).toMatchObject({ authoritativeWindowId: 51, graphStatus: 'ready' })
      expectLiveLeaf(rt2, TAB_A, LEAF_A, 'pty-a')
      expectLiveLeaf(rt2, TAB_B, LEAF_B, 'pty-b')
    } finally {
      h.dispose()
    }
  })

  it('pushes profileSaveDelay host actions to update app:isProfileStateSaveDelayed including initial and replacement state', async () => {
    const h = createHarness()
    const mainWin = makeFakeWindow(61, 'main', MAIN_WINDOW_KEY)
    try {
      expect(isProfileStateSaveDelayed()).toBe(false)
      await h.runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
        op: 'profileSaveDelay',
        delayed: true
      })
      expect(isProfileStateSaveDelayed()).toBe(true)
      expect(mainWin.webContents.send).toHaveBeenCalledWith(
        'app:profileStateSaveDelayChanged',
        true
      )

      // Replacement backend resets stale delay state on startup.
      mainWin.webContents.send.mockClear()
      await h.runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
        op: 'profileSaveDelay',
        delayed: false
      })
      expect(isProfileStateSaveDelayed()).toBe(false)
      expect(mainWin.webContents.send).toHaveBeenCalledWith(
        'app:profileStateSaveDelayChanged',
        false
      )
    } finally {
      h.dispose()
    }
  })

  it('does zero extra disk reads and leaks zero listeners from N=10 to 10N=100 syncWindowGraph and getStatus calls', async () => {
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    const h = createHarness(runtime)
    const mainWin = makeFakeWindow(71, 'main', MAIN_WINDOW_KEY)
    const readFileSpy = vi.spyOn(fsPromises, 'readFile')
    const navListenersBefore = mainWin.webContents.listenerCount('did-start-navigation')
    const destroyedListenersBefore = mainWin.webContents.listenerCount('destroyed')
    try {
      for (let i = 0; i < 10; i++) {
        await h.invoke('runtime:syncWindowGraph', mainWin.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-scale'
        })
        await h.invoke('runtime:getStatus', mainWin.event)
      }
      const readsAt10 = readFileSpy.mock.calls.length
      const navAt10 = mainWin.webContents.listenerCount('did-start-navigation')
      const destroyedAt10 = mainWin.webContents.listenerCount('destroyed')

      for (let i = 0; i < 100; i++) {
        await h.invoke('runtime:syncWindowGraph', mainWin.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-scale'
        })
        await h.invoke('runtime:getStatus', mainWin.event)
      }
      expect(readFileSpy.mock.calls.length - readsAt10).toBe(0)
      expect(navAt10).toBe(navListenersBefore)
      expect(mainWin.webContents.listenerCount('did-start-navigation')).toBe(navListenersBefore)
      expect(destroyedAt10).toBe(destroyedListenersBefore)
      expect(mainWin.webContents.listenerCount('destroyed')).toBe(destroyedListenersBefore)
    } finally {
      h.dispose()
    }
  })

  it('does not latch servesHeadlessGraph when promotion fails and headless authority republishes', async () => {
    const permanentHeadless = createRealRuntime()
    publishHeadlessRuntimeGraph(permanentHeadless)
    expect(permanentHeadless.servesWithoutWindow()).toBe(true)

    const defaultMain = createRealRuntime()
    defaultMain.attachWindow(80)
    await defaultMain.syncWindowGraph(80, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-default-main'
    })
    expect(defaultMain.servesWithoutWindow()).toBe(false)
    defaultMain.markGraphUnavailable(80)
    expect(defaultMain.servesWithoutWindow()).toBe(true)

    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    expect(runtime.servesWithoutWindow()).toBe(false)
    runtime.attachWindow(81)
    expect(runtime.getStatus()).toMatchObject({
      authoritativeWindowId: 81,
      graphStatus: 'reloading'
    })
    runtime.markGraphReloadFailed(81, 'renderer-process-gone')
    expect(runtime.getStatus()).toMatchObject({
      authoritativeWindowId: 0,
      graphStatus: 'ready'
    })
    expect(runtime.servesWithoutWindow()).toBe(false)
    expect(runtime.getMobileDisplayMode('pty-a')).toBe('auto')
  })

  it('keeps headless authority when a graph is rejected after promotion times out', async () => {
    vi.useFakeTimers()
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    const h = createHarness(runtime)
    const main = makeFakeWindow(94, 'main', MAIN_WINDOW_KEY)
    const tab = {
      tabId: TAB_A,
      worktreeId: WORKTREE_A,
      title: null,
      activeLeafId: null,
      layout: null
    }
    const graph = { leaves: [], rendererGeneration: 'gen-main' }
    const sync = (tabs: (typeof tab)[], window = main) =>
      h.invoke('runtime:syncWindowGraph', window.event, { ...graph, tabs })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    try {
      const headless = { authoritativeWindowId: 0, graphStatus: 'ready' }
      expect(runtime.getStatus().graphStatus).toBe('reloading')
      vi.advanceTimersByTime(15_000)
      expect(runtime.getStatus()).toMatchObject(headless)
      timers.mockClear()

      await expect(sync([tab, tab])).rejects.toThrow('duplicate_runtime_tab_id')
      expect.soft(runtime.getStatus()).toMatchObject(headless)
      expect(timers.mock.calls.filter(([, delay]) => delay === 15_000)).toHaveLength(0)

      const secondary = makeFakeWindow(95, 'workspace', 'ws-secondary')
      await expect(sync([], secondary)).resolves.toMatchObject({ authoritativeWindowId: 95 })
      await expect(sync([tab, tab])).rejects.toThrow('duplicate_runtime_tab_id')
      secondary.win.closeNow()
      expect(runtime.getStatus()).toMatchObject(headless)

      await expect(sync([tab])).resolves.toMatchObject({
        authoritativeWindowId: 94,
        graphStatus: 'ready'
      })
    } finally {
      timers.mockRestore()
      h.dispose()
      vi.useRealTimers()
    }
  })

  it('restores the agent list after a cancelled navigation even if the surviving document synced', async () => {
    vi.useFakeTimers()
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
    const h = createHarness(runtime)
    const main = makeFakeWindow(93, 'main', MAIN_WINDOW_KEY)
    const publication = { publishedAt: 1, verdicts: {} }
    const url = 'http://localhost:5173/index.html?reload=1'
    try {
      expect(runtime.getStatus()).toMatchObject({
        authoritativeWindowId: 93,
        graphStatus: 'reloading'
      })
      vi.advanceTimersByTime(15_000)
      expect(runtime.getStatus()).toMatchObject({ authoritativeWindowId: 0, graphStatus: 'ready' })
      runtime.setAgentListPublication(publication)

      main.webContents.emit('did-start-navigation', {}, url, false, true)
      expect(runtime.readAgentListPublication()).toBeNull()
      await expect(
        h.invoke('runtime:syncWindowGraph', main.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: 'gen-surviving-main'
        })
      ).resolves.toMatchObject({ authoritativeWindowId: 93, graphStatus: 'ready' })

      main.webContents.emit('will-navigate', { defaultPrevented: true }, url, false, true)
      await Promise.resolve()
      expect(runtime.readAgentListPublication()).toEqual(publication)
    } finally {
      h.dispose()
      vi.useRealTimers()
    }
  })

  it.each([
    ['timeout', 91],
    ['timeout', 92],
    ['crash', 92]
  ] as const)(
    'after a main %s, the first publisher %i owns both windows’ graph',
    async (failure, first) => {
      vi.useFakeTimers()
      const runtime = createRealRuntime()
      publishHeadlessRuntimeGraph(runtime, { permanentHeadless: false })
      const h = createHarness(runtime)
      const main = makeFakeWindow(91, 'main', MAIN_WINDOW_KEY)
      const secondary = makeFakeWindow(92, 'workspace', 'ws-secondary')
      const sync = (id: number) =>
        h.invoke('runtime:syncWindowGraph', id === 91 ? main.event : secondary.event, {
          tabs: [],
          leaves: [],
          rendererGeneration: `gen-${id}`,
          projectSectionCatalog: { repos: [], projects: [], setups: [], projectOrderBy: 'recent' },
          mountedLeaves: [
            id === 91
              ? { tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }
              : { tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }
          ]
        })
      try {
        expect(runtime.getStatus()).toMatchObject({
          authoritativeWindowId: 91,
          graphStatus: 'reloading'
        })
        if (failure === 'timeout') {
          vi.advanceTimersByTime(15_000)
        } else {
          main.webContents.emit('render-process-gone')
        }
        const headless = { authoritativeWindowId: 0, graphStatus: 'ready' }
        expect(runtime.getStatus()).toMatchObject(headless)
        if (failure === 'crash') {
          const writes = vi.spyOn(storeOf(runtime)!, 'setWorkspaceSession')
          const timers = vi.spyOn(globalThis, 'setTimeout')
          for (const focused of [true, false, true]) {
            h.notifyBackend('window:visibility', [
              {
                live: true,
                visible: true,
                focused,
                battery: false,
                windows: [
                  {
                    windowKey: MAIN_WINDOW_KEY,
                    kind: 'main',
                    rendererId: main.webContents.id,
                    windowId: 91,
                    crashed: true,
                    focused: false
                  },
                  {
                    windowKey: 'ws-secondary',
                    kind: 'workspace',
                    rendererId: secondary.webContents.id,
                    windowId: 92,
                    crashed: false,
                    focused
                  }
                ]
              }
            ])
            expect.soft(runtime.getStatus()).toMatchObject(headless)
            vi.advanceTimersByTime(16_000)
          }
          expect.soft(writes).not.toHaveBeenCalled()
          expect(timers.mock.calls.filter(([, delay]) => delay === 15_000)).toHaveLength(0)
          timers.mockRestore()
        }
        h.notifyBackend('window:graphLifecycle', [
          { op: 'reloadStarted', windowId: 91, isMain: true, reloadToken: 1 }
        ])
        expect(runtime.getStatus()).toMatchObject(headless)
        const ready = { authoritativeWindowId: first, graphStatus: 'ready' }
        expect(await sync(first)).toMatchObject(ready)
        if (first === 92) {
          expectLiveLeaf(runtime, TAB_B, LEAF_B, 'pty-b')
        }
        expect(await sync(first === 91 ? 92 : 91)).toMatchObject(ready)
        expectLiveLeaf(runtime, TAB_A, LEAF_A, 'pty-a')
        expectLiveLeaf(runtime, TAB_B, LEAF_B, 'pty-b')
        expect(readMobileProjectSectionsWithWindow().windowId).toBe(first)
        expect(runtime.getMobileDisplayMode('pty-b')).toBe('auto')
      } finally {
        h.dispose()
        vi.useRealTimers()
      }
    }
  )
})
