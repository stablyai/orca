import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { lineageEdge } from '#shared/window-ownership/window-ownership.test-fixture'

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

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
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
    webContents: {
      fromId: (id: number) =>
        mocks.browserWindows.find((win) => win.webContents.id === id)?.webContents ?? null
    },
    powerMonitor: Object.assign(new EE(), { isOnBatteryPower: () => false }),
    shell: { trashItem: vi.fn(async () => {}) }
  }
})

vi.mock('../i18n/main-i18n', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    mainI18n: Object.assign(new EE(), { language: 'en' }),
    translateMain: (_k: string, fb: string) => fb
  }
})

import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '#shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '#shared/backend/backend-runtime-contract'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from '#shared/backend/backend-window-host-contract'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { installBackendWindowGraphLifecycle } from '../ipc/runtime-client/backend-window-graph-lifecycle'
import { installBackendWorktreeVisibility } from '../ipc/runtime-client/backend-worktree-visibility'
import { publishHeadlessRuntimeGraph } from '../runtime/session-graph/headless-runtime-graph'
import { registerBoundPty, storeOf } from '../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { reportProfileStateSaveDelay } from '../startup/profile-startup/profile-state-save-delay'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import {
  makeOwnershipRow,
  restartCatalog,
  readyWindowPorts,
  restoreRecord,
  wsClaim
} from '../runtime/window-ownership/window-ownership-service.test-fixture'
import { createBackendWindowHostRestore } from '../window/ownership/backend-window-host-restore'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { registerBackendWindowGraphIpcHandlers } from './backend-window-graph-ipc-registration'
import { installBackendWindowHost } from './backend-window-host'
import { installBackendWindowRelays } from './backend-window-relays'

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
  const session = store.getWorkspaceSession('local')
  store.parts.sessionSnapshots.setWorkspaceSession(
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

function makeFakeWindow(
  id: number,
  kind: 'main' | 'workspace' | 'bot' | 'dashboard',
  windowKey: string
) {
  const wcEmitter = new EventEmitter()
  const winEmitter = new EventEmitter()
  const mainFrame = { id: `frame-${id}` }
  let loading = false
  let focused = true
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
    isVisible: () => !destroyed,
    isFocused: () => !destroyed && focused,
    setFocused: (next: boolean) => {
      focused = next
    },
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

const idleControl = { readRuntimeControl: async () => null, callRuntimeControl: async () => null }

function createHarness(initialRuntime = createRealRuntime()) {
  let runtime = initialRuntime
  let coreHost = createBackendCoreIpcHost()
  let disposeBackend = registerBackendWindowGraphIpcHandlers({
    registrar: coreHost.registrar,
    runtime
  })
  const callRuntimeControl = async (method: string, params: unknown, signal?: AbortSignal) => {
    if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
      coreHost.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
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
  const control = { callRuntimeControl, readRuntimeControl: callRuntimeControl }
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
      publishHeadlessRuntimeGraph(runtime.parts.graph, { permanentHeadless: false })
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

  it('keeps reload separate from close: cancelled reload preserves live panes, close calls markGraphUnavailable', async () => {
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime.parts.graph, { permanentHeadless: false })
    const h = createHarness(runtime)
    const unavailableSpy = vi.spyOn(runtime.parts.graph.graphLifecycle, 'markGraphUnavailable')
    const reloadFailedSpy = vi.spyOn(runtime.parts.graph.graphLifecycle, 'markGraphReloadFailed')
    const mainWin = makeFakeWindow(41, 'main', MAIN_WINDOW_KEY)
    try {
      await h.invoke('runtime:syncWindowGraph', mainWin.event, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-live-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      expect(runtime.parts.host.getStatus().graphStatus).toBe('ready')

      // Start a same-origin reload: marks reloading without calling markGraphUnavailable.
      mainWin.webContents.emit(
        'did-start-navigation',
        {},
        'http://localhost:5173/index.html?reload=1',
        false,
        true
      )
      expect(runtime.parts.host.getStatus().graphStatus).toBe('reloading')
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
      expect(runtime.parts.host.getStatus().graphStatus).toBe('ready')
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

  it('keeps headless authority when a graph is rejected after promotion times out', async () => {
    vi.useFakeTimers()
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime.parts.graph, { permanentHeadless: false })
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
      expect(runtime.parts.host.getStatus().graphStatus).toBe('reloading')
      vi.advanceTimersByTime(15_000)
      expect(runtime.parts.host.getStatus()).toMatchObject(headless)
      timers.mockClear()

      await expect(sync([tab, tab])).rejects.toThrow('duplicate_runtime_tab_id')
      expect(runtime.parts.host.getStatus()).toMatchObject(headless)
      expect(timers.mock.calls.filter(([, delay]) => delay === 15_000)).toHaveLength(0)

      const secondary = makeFakeWindow(95, 'workspace', 'ws-secondary')
      await expect(sync([], secondary)).resolves.toMatchObject({ authoritativeWindowId: 95 })
      await expect(sync([tab, tab])).rejects.toThrow('duplicate_runtime_tab_id')
      secondary.win.closeNow()
      expect(runtime.parts.host.getStatus()).toMatchObject(headless)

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

  it('keeps unlisted layouts across refused moves and honors releases during restore', async () => {
    vi.useFakeTimers()
    const runtime = createRealRuntime()
    const own = runtime.parts.window.windowOwnership
    const identity = workspaceIdentityOf('local', WORKTREE_B)
    const projectClaim = { kind: 'project', hostId: 'local', repoId: 'repo-1' } as const
    const local = wsClaim('repo-2::/listed')
    const localId = workspaceIdentityOf('local', local.workspaceKey)
    const offline = { ...wsClaim('repo-3::/offline'), hostId: 'runtime:offline' } as const
    const parent = wsClaim('repo-2::/parent')
    const parentRow = makeOwnershipRow(parent.workspaceKey, 'repo-2')
    const child = makeOwnershipRow('repo-2::/child', 'repo-2')
    const childId = workspaceIdentityOf('local', child.id)
    const rows = [makeOwnershipRow(local.workspaceKey, 'repo-2'), parentRow]
    const lineageById = { [child.id]: lineageEdge(child, parentRow) }
    let listed = false
    own.setPorts({
      catalog: {
        ...restartCatalog(rows),
        getMembershipInput: () => ({
          rows,
          lineageById,
          isListed: (ws) => listed && ws === identity
        }),
        waitForInitialRows: () =>
          rows.includes(child) ? Promise.resolve() : new Promise<void>(() => {})
      }
    })
    const core = createBackendCoreIpcHost()
    const host = installBackendWindowHost({
      runtime,
      registrar: core.registrar,
      callHost: async () => null,
      windowRestore: {
        owners: { [identity]: 'project', [localId]: 'mixed', [childId]: 'mixed' },
        records: [
          restoreRecord('project', projectClaim),
          restoreRecord('mixed', local, parent, offline)
        ]
      }
    })
    try {
      await host.installed
      const subscribe = async (key: string) => {
        await own.ready
        const { layout } = runtime.parts
        const { snapshot, unsubscribe } = layout.subscribeWorkspaceLayoutsForWindow(key, () => {})
        unsubscribe()
        return snapshot.map((entry) => entry.key)
      }
      const first = Promise.all([subscribe(MAIN_WINDOW_KEY), subscribe('project')])
      await vi.advanceTimersByTimeAsync(5001)
      const [main, project] = await first
      expect(project).toContain(WORKTREE_B)
      expect(main).not.toContain(WORKTREE_B)
      expect(own.claimsSnapshot().ownerByWorkspace[identity]).toBe('project')
      const refused = await own.release('project', projectClaim, { targetWindowKey: 'closed' })
      expect(refused).toEqual({ ok: false, code: 'target_failed' })
      await own.reconcileMembershipNow()
      expect(own.ownerOf(identity)).toBe('project')
      own.setPorts({ windows: readyWindowPorts() })
      const released = await own.release('mixed', local, { targetWindowKey: MAIN_WINDOW_KEY })
      expect(released.ok).toBe(true)
      expect(own.ownerOf(localId)).toBe(MAIN_WINDOW_KEY)
      expect(own.ownerOf(childId)).toBe('mixed')
      rows.push(child)
      await own.reconcileMembershipNow()
      const moved = await own.claim(parent, 'new-window', {
        cause: 'user',
        sourceWindowKey: 'mixed'
      })
      assert(moved.ok)
      expect(moved.windowKey).not.toBe('mixed')
      expect(own.ownerOf(childId)).toBe(moved.windowKey)
      expect((await own.release(moved.windowKey, parent)).ok).toBe(true)
      expect(own.ownerOf(childId)).toBe(MAIN_WINDOW_KEY)
      listed = true
      await own.reconcileMembershipNow()
      expect(own.ownerOf(identity)).toBe(MAIN_WINDOW_KEY)
    } finally {
      host.dispose()
      core.dispose()
      vi.useRealTimers()
    }
  })

  it('after a restart, holds window notifier until finishRestore so a secondary workspace command never goes to main', async () => {
    const runtime = createRealRuntime()
    runtime.parts.window.windowOwnership.setPorts({ catalog: restartCatalog() })
    publishHeadlessRuntimeGraph(runtime.parts.graph, { permanentHeadless: false })
    const coreHost = createBackendCoreIpcHost()
    const terminalHost = createBackendTerminalIpcHost()
    terminalHost.attachRuntime(runtime)
    const runtimeForwarder = createBackendRuntimeForwarder(idleControl)
    const callHost = (params: unknown) =>
      runtimeForwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params)
    const notifyHost = async (params: unknown) => {
      await callHost(params).catch(() => {})
    }
    const relays = installBackendWindowRelays({
      runtime,
      coreIpcHost: coreHost,
      callHost,
      notifyHost,
      setWindowSurface: (surface) => terminalHost.setWindowSurface(surface)
    })
    const disposeGraph = registerBackendWindowGraphIpcHandlers({
      registrar: coreHost.registrar,
      runtime,
      onWindowLifecycle: relays.onWindowLifecycle
    })
    const windowHost = installBackendWindowHost({
      runtime,
      registrar: coreHost.registrar,
      callHost,
      onWindowRowOpened: relays.ensureRow,
      onRestoreFinished: relays.onRestoreFinished
    })
    const mainWin = makeFakeWindow(41, 'main', MAIN_WINDOW_KEY)
    const secondaryWin = makeFakeWindow(42, 'workspace', 'ws-secondary')
    const invokeWindowHost = (call: unknown) =>
      coreHost.invoke(
        BackendRuntimeControlInvokeParamsSchema.parse({
          channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
          senderId: 0,
          args: [call]
        }),
        new AbortController().signal
      )

    try {
      // Main publishes reconnected visibility before claims are reseeded.
      coreHost.notify(
        BackendRuntimeControlNotifyParamsSchema.parse({
          channel: 'window:visibility',
          senderId: 0,
          args: [
            {
              live: true,
              visible: true,
              focused: true,
              battery: false,
              reconnected: true,
              windows: [
                {
                  windowKey: MAIN_WINDOW_KEY,
                  kind: 'main',
                  rendererId: mainWin.webContents.id,
                  windowId: mainWin.win.id,
                  crashed: false,
                  focused: true,
                  loading: false
                },
                {
                  windowKey: 'ws-secondary',
                  kind: 'workspace',
                  rendererId: secondaryWin.webContents.id,
                  windowId: secondaryWin.win.id,
                  crashed: false,
                  focused: false,
                  loading: false
                }
              ]
            }
          ]
        })
      )

      await runtime.parts.graph.syncWindowGraph(41, {
        tabs: [
          { tabId: TAB_A, worktreeId: WORKTREE_A, title: 'A', activeLeafId: LEAF_A, layout: null }
        ],
        leaves: [
          { tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 1, ptyId: 'pty-a', worktreeId: WORKTREE_A }
        ],
        rendererGeneration: 'gen-main'
      })
      await runtime.parts.graph.syncWindowGraph(42, {
        tabs: [
          { tabId: TAB_B, worktreeId: WORKTREE_B, title: 'B', activeLeafId: LEAF_B, layout: null }
        ],
        leaves: [
          { tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 2, ptyId: 'pty-b', worktreeId: WORKTREE_B }
        ],
        rendererGeneration: 'gen-sec'
      })
      const handleB = (await runtime.parts.queries.listTerminals()).terminals.find(
        (terminal) => terminal.worktreeId === WORKTREE_B
      )!.handle

      // Before finishRestore settles, a command for the secondary workspace must NOT reach main.
      const beforeRestore = await runtime.parts.queries.terminalFocus.focus(handleB)
      expect(beforeRestore.navigated).toBe(false)
      expect(mainWin.webContents.send).not.toHaveBeenCalled()
      expect(secondaryWin.webContents.send).not.toHaveBeenCalled()

      // Reseed claims and settle finishRestore; the same command now goes only to the secondary window.
      await invokeWindowHost({
        call: 'restore',
        args: { records: [restoreRecord('ws-secondary', wsClaim(WORKTREE_B))] }
      })
      await invokeWindowHost({
        call: 'finishRestore',
        args: { registeredWindowKeys: [MAIN_WINDOW_KEY, 'ws-secondary'] }
      })

      const afterRestore = await runtime.parts.queries.terminalFocus.focus(handleB)
      await Promise.resolve()
      expect(afterRestore.navigated).toBe(true)
      expect(mainWin.webContents.send).not.toHaveBeenCalled()
      expect(secondaryWin.webContents.send).toHaveBeenCalledWith('ui:focusTerminal', {
        tabId: TAB_B,
        worktreeId: WORKTREE_B,
        leafId: LEAF_B
      })
    } finally {
      windowHost.dispose()
      disposeGraph()
      relays.dispose()
      runtimeForwarder.dispose()
      terminalHost.dispose()
      coreHost.dispose()
    }
  })

  it('still runs finishRestore after a restart when primary closed before startup restore with saved secondaries', async () => {
    const calls: string[] = []
    let primaryDestroyed = false
    const restore = createBackendWindowHostRestore({
      invoke: async (req) => {
        calls.push(req.call)
        return req.call === 'restore' ? { restorable: [] } : null
      },
      isQuitting: () => false,
      readOwners: () => ({}),
      clearStaleReaderIfNeeded: () => {}
    })
    try {
      const savedSecondary = [
        { windowKey: 'ws-saved', kind: 'workspace' as const, bounds: null, display: null }
      ]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Restore checks only primaryWindow.isDestroyed().
      const fakePrimary = { isDestroyed: () => primaryDestroyed } as Parameters<
        typeof restore.restoreStartupWindows
      >[0]
      await restore.restoreStartupWindows(fakePrimary, Promise.resolve(savedSecondary))
      primaryDestroyed = true
      restore.onBackendConnectionChanged(true, 'inc-a')
      for (let i = 0; i < 5; i += 1) {
        await Promise.resolve()
      }
      calls.length = 0

      restore.onBackendConnectionChanged(false)
      restore.onBackendConnectionChanged(true, 'inc-b')
      for (let i = 0; i < 5; i += 1) {
        await Promise.resolve()
      }
      expect(calls).toContain('finishRestore')
    } finally {
      restore.dispose()
    }
  })

  it('recovers window command delivery after loadFinished is refused by a full runtime-control queue', async () => {
    const runtime = createRealRuntime()
    publishHeadlessRuntimeGraph(runtime.parts.graph, { permanentHeadless: false })
    const coreHost = createBackendCoreIpcHost()
    const terminalHost = createBackendTerminalIpcHost()
    terminalHost.attachRuntime(runtime)
    const runtimeForwarder = createBackendRuntimeForwarder(idleControl)
    const nodePort = (p: MessageChannel['port1']): BackendPort => ({
      postMessage: (m) => p.postMessage(m),
      onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
      onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
      close: () => p.close()
    })
    const { port1, port2 } = new MessageChannel()
    const mainRpc = new BackendPortRpc(
      nodePort(port1),
      'desktop',
      (method, params, signal) => runtimeForwarder.handleRuntimeControl(method, params, signal),
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const backendRpc = new BackendPortRpc(
      nodePort(port2),
      'backend',
      async (method, params, signal) => {
        if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
          return coreHost.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
        }
        if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
          coreHost.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
          return null
        }
        throw new Error(`Unexpected method: ${method}`)
      },
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const control = {
      readRuntimeControl: mainRpc.call.bind(mainRpc),
      callRuntimeControl: mainRpc.call.bind(mainRpc)
    }
    const callHost = (params: unknown) =>
      backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params)
    const windowSurface: { current: Parameters<typeof terminalHost.setWindowSurface>[0] } = {
      current: null
    }
    let focusReturned = false
    const onFocus = () => {
      focusReturned = true
    }
    const relays = installBackendWindowRelays({
      syncLimitsWindows(main) {
        main?.removeListener?.('focus', onFocus)
        main?.on?.('focus', onFocus)
      },
      runtime,
      coreIpcHost: coreHost,
      callHost,
      notifyHost: async (params) => {
        await callHost(params).catch(() => {})
      },
      setWindowSurface: (surface) => {
        windowSurface.current = surface
        terminalHost.setWindowSurface(surface)
      }
    })
    const disposeGraph = registerBackendWindowGraphIpcHandlers({
      registrar: coreHost.registrar,
      runtime,
      onWindowLifecycle: relays.onWindowLifecycle
    })
    const releases: (() => void)[] = []
    let holdFill = true
    coreHost.registrar.handle('session:get', () =>
      holdFill ? new Promise<string>((r) => releases.push(() => r('ok'))) : 'ok'
    )

    const mainWin = makeFakeWindow(41, 'main', MAIN_WINDOW_KEY)
    const lifecycle = installBackendWindowGraphLifecycle(control, () => visibility.invalidate())
    const visibility = installBackendWorktreeVisibility(control, lifecycle.isLoading)
    visibility.connectionChanged(true)
    lifecycle.connectionChanged(true)

    const syncMainGraph = (rendererGeneration: string) =>
      runtime.parts.graph.syncWindowGraph(41, {
        tabs: [
          { tabId: TAB_A, worktreeId: WORKTREE_A, title: 'A', activeLeafId: LEAF_A, layout: null }
        ],
        leaves: [
          { tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 1, ptyId: 'pty-a', worktreeId: WORKTREE_A }
        ],
        rendererGeneration
      })

    try {
      await vi.waitFor(() => expect(mainRpc.pendingCount).toBe(0))
      await syncMainGraph('gen-1')

      // Start reload; core suspends delivery to this window.
      mainWin.webContents.emit(
        'did-start-navigation',
        {},
        'http://localhost:5173/index.html?reload=1',
        false,
        true
      )
      await vi.waitFor(() => expect(runtime.parts.host.getStatus().graphStatus).toBe('reloading'))
      await vi.waitFor(() => expect(mainRpc.pendingCount).toBe(0))

      // Fill the real runtime-control queue (256 in flight + 4,096 waiting).
      const fillCall = () =>
        control.callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
          channel: 'session:get',
          senderId: 0,
          args: []
        })
      const fillQueue = async () => {
        holdFill = true
        const inFlight = Array.from({ length: 256 }, fillCall)
        await vi.waitFor(() => expect(releases).toHaveLength(256))
        const waiting = Array.from({ length: 4_096 }, fillCall)
        expect(mainRpc.waitingCount).toBe(4_096)
        return async () => {
          holdFill = false
          for (const release of releases.splice(0)) {
            release()
          }
          await Promise.all([...inFlight, ...waiting])
          await vi.waitFor(() => expect(mainRpc.pendingCount).toBe(0))
        }
      }
      const drainMainFinish = await fillQueue()

      // Finish reload while the queue is full: the final window table must survive.
      mainWin.webContents.emit('did-finish-load')
      await Promise.resolve()
      await Promise.resolve()

      // Delivery resumes without another window event.
      await drainMainFinish()
      await syncMainGraph('gen-2')
      const handleA = (await runtime.parts.queries.listTerminals()).terminals.find(
        (t) => t.worktreeId === WORKTREE_A
      )!.handle
      await vi.waitFor(() => expect(backendRpc.pendingCount).toBe(0))
      mainWin.webContents.send.mockClear()
      const res = await runtime.parts.queries.terminalFocus.focus(handleA)
      await vi.waitFor(() => expect(backendRpc.pendingCount).toBe(0))
      expect(res.navigated).toBe(true)
      const focusCalls = mainWin.webContents.send.mock.calls.filter(
        ([channel]) => channel === 'ui:focusTerminal'
      )
      expect(focusCalls).toEqual([
        ['ui:focusTerminal', { tabId: TAB_A, worktreeId: WORKTREE_A, leafId: LEAF_A }]
      ])

      // First row with loading=false after a reloadStarted recorded in pendingReload must not stay blocked.
      const drainForOpen = await fillQueue()
      focusReturned = false
      mainWin.win.setFocused(false)
      mainWin.win.emit('blur')
      mainWin.win.setFocused(true)
      mainWin.win.emit('focus')
      const secondWin = makeFakeWindow(42, 'workspace', 'win-second')
      await Promise.resolve()
      await Promise.resolve()
      await drainForOpen()
      expect(focusReturned).toBe(true)

      secondWin.webContents.emit(
        'did-start-navigation',
        {},
        'http://localhost:5173/index.html?reload=2',
        false,
        true
      )
      await vi.waitFor(() => expect(mainRpc.pendingCount).toBe(0))

      const drainForSecondFinish = await fillQueue()
      secondWin.webContents.emit('did-finish-load')
      await Promise.resolve()
      await Promise.resolve()
      await drainForSecondFinish()

      secondWin.win.emit('focus')
      await vi.waitFor(() => expect(mainRpc.pendingCount).toBe(0))
      secondWin.webContents.send.mockClear()
      expect(
        windowSurface.current?.sendToWindow?.(42, 'ui:focusTerminal', {
          tabId: TAB_B,
          worktreeId: WORKTREE_B,
          leafId: LEAF_B
        })
      ).toBe(true)
      await vi.waitFor(() => expect(backendRpc.pendingCount).toBe(0))
      expect(secondWin.webContents.send).toHaveBeenCalledWith('ui:focusTerminal', {
        tabId: TAB_B,
        worktreeId: WORKTREE_B,
        leafId: LEAF_B
      })

      const drainClose = await fillQueue()
      secondWin.win.closeNow()
      mainWin.win.closeNow()
      await drainClose()
      expect(windowSurface.current?.hasWindow?.(41)).toBe(false)
      expect(windowSurface.current?.hasWindow?.(42)).toBe(false)
    } finally {
      visibility.dispose()
      lifecycle.dispose()
      disposeGraph()
      relays.dispose()
      backendRpc.close()
      mainRpc.close()
      runtimeForwarder.dispose()
      terminalHost.dispose()
      coreHost.dispose()
    }
  })
})
