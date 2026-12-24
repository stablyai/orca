import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_RUNTIME_RPC_LIMITS } from '../../../shared/backend/backend-runtime-contract'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import type {
  RendererShutdownCapture,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type FullAppWindowKind
} from '../../window/app-window-registry'
import { createBackendWindowHostBridge } from '../../window/ownership/backend-window-host-bridge'
import {
  createBackendShutdownCheckpointService,
  drainBackendShutdownCheckpoint
} from './backend-shutdown-checkpoint'

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { quit: vi.fn() }),
    ipcMain: Object.assign(new EventEmitter(), { handle: vi.fn(), removeHandler: vi.fn() })
  }
})

const quitMocks = vi.hoisted(() => {
  const mainProcessState: {
    isQuitting: boolean
    isServeMode: boolean
    store: null
    core: Record<string, never>
    backend: { stop(): Promise<void> } | null
    awaitPendingBackendShutdownCheckpoint: (() => Promise<ShutdownCheckpointResult>) | null
  } = {
    isQuitting: false,
    isServeMode: false,
    store: null,
    core: {},
    backend: null,
    awaitPendingBackendShutdownCheckpoint: null
  }
  return { mainProcessState }
})

vi.mock('electron', () => ({
  app: electron.app,
  ipcMain: electron.ipcMain,
  BrowserWindow: {
    getFocusedWindow: () => null,
    getAllWindows: () => []
  },
  screen: {
    getAllDisplays: () => [],
    getDisplayMatching: () => ({
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      scaleFactor: 1
    })
  },
  webContents: { fromId: () => undefined },
  Menu: {},
  Notification: class {}
}))
vi.mock('../../../shared/backend/desktop-core-owner-switch', () => ({
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true,
  isDesktopCoreOwnerBackend: () => true
}))
vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: quitMocks.mainProcessState
}))
vi.mock('../../startup/cloud-startup/cloud-lifecycle', () => ({
  fenceMainProcessCloudOnQuit: vi.fn()
}))
vi.mock('../../tray/system-tray', () => ({ destroySystemTray: vi.fn() }))
vi.mock('../../tray/mac-menu-bar-tray', () => ({
  waitForMacMenuBarRetirement: vi.fn(() => Promise.resolve())
}))
vi.mock('../../dock/unread-badge', () => ({
  setUnreadDockBadgeCount: vi.fn(),
  disposeUnreadDockBadge: vi.fn()
}))
vi.mock('../../macos-permissions/macos-tcc-prompt-notice', () => ({ stopTccPromptNotice: vi.fn() }))
vi.mock('../../startup/configure-process', () => ({ isDevParentShutdownRequested: () => false }))
vi.mock('../../browser/hub/browser-hub-loader', () => ({
  closeBrowserHubLoader: () => null,
  getLoadedBrowserHub: () => null
}))
vi.mock('../../updater/lifecycle/serve-supervisor-install-park', () => ({
  pendingServeSupervisorQuitCommit: () => Promise.resolve()
}))
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client',
  () => ({
    closeEnvironmentStore: () => Promise.resolve()
  })
)
vi.mock('../../telemetry/client', () => ({ shutdownTelemetry: () => Promise.resolve() }))
vi.mock('../../observability/index', () => ({ shutdownObservability: () => Promise.resolve() }))

const emptyCapture: RendererShutdownCapture = { sessions: [], ui: {} }

const nodePort = (p: MessageChannel['port1']): BackendPort => ({
  postMessage: (m) => p.postMessage(m),
  onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
  onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
  close: () => p.close()
})

function createPairedCheckpointHarness(
  handler: (windowKey?: string) => ShutdownCheckpointResult | Promise<ShutdownCheckpointResult>
) {
  const coreIpc = createBackendCoreIpcHost()
  coreIpc.registrar.handle(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL, (_event, _capture, windowKey) =>
    handler(typeof windowKey === 'string' ? windowKey : undefined)
  )
  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async () => null,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      expect(method).toBe(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD)
      return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const client = {
    callRuntimeControl: (method: string, params: unknown, signal?: AbortSignal) =>
      mainRpc.call(method, params, signal)
  }
  return {
    client,
    dispose() {
      backendRpc.close()
      mainRpc.close()
      coreIpc.dispose()
    }
  }
}

class FakeWebContents extends EventEmitter {
  static nextId = 1_000
  readonly id = FakeWebContents.nextId++
  destroyed = false
  isDestroyed = () => this.destroyed
  isCrashed = () => false
  send = () => {}
}

class FakeWindow extends EventEmitter {
  static nextId = 500
  readonly id = FakeWindow.nextId++
  readonly webContents = new FakeWebContents()
  destroyed = false
  isDestroyed = () => this.destroyed
  isFocused = () => false
  closeAndDestroy(): void {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function registerFakeWindow(kind: FullAppWindowKind, windowKey: string): FakeWindow {
  const win = new FakeWindow()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only BrowserWindow fields read by registerAppWindow.
  registerAppWindow(win as unknown as BrowserWindow, { kind, restore: 'window-list', windowKey })
  return win
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetAppWindowRegistryForTests()
  electron.app.removeAllListeners()
  electron.app.quit.mockReset()
  quitMocks.mainProcessState.backend = null
  quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = null
})

describe('createBackendShutdownCheckpointService', () => {
  it('returns staged ok synchronously and forwards durability over runtime-control.invoke', async () => {
    const calls: { method: string; params: unknown }[] = []
    let resolveRpc!: (result: unknown) => void
    const service = createBackendShutdownCheckpointService({
      callRuntimeControl: (method, params) => {
        calls.push({ method, params })
        return new Promise((resolve) => {
          resolveRpc = resolve
        })
      }
    })

    const writer = { windowKey: 'main', windowKind: 'main' as const, webContentsId: 42 }
    const result = service.stage(emptyCapture, 'main', writer)

    expect(result.staged).toEqual({ ok: true })
    expect(calls).toEqual([
      {
        method: BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
        params: {
          channel: BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
          senderId: 42,
          args: [emptyCapture, 'main', writer]
        }
      }
    ])

    resolveRpc({ ok: true })
    await expect(result.durable).resolves.toEqual({ ok: true })
    await expect(service.awaitPending()).resolves.toEqual({ ok: true })
  })

  it('tracks settled failures per window, clears only on a newer success for that window, and drops succeeded records', async () => {
    let nextResult: () => Promise<ShutdownCheckpointResult> = async () => ({ ok: false })
    const pair = createPairedCheckpointHarness(() => nextResult())
    const service = createBackendShutdownCheckpointService(pair.client)
    try {
      // Already-settled failure on main stays reported by awaitPending().
      const failMain = service.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 1 })
      await expect(failMain.durable).resolves.toEqual({ ok: false })
      await expect(service.awaitPending()).resolves.toEqual({ ok: false })

      // A newer success for a different window does NOT clear main's failure.
      nextResult = async () => ({ ok: true })
      const okSecondary = service.stage(emptyCapture, 'ws-1', {
        windowKey: 'ws-1',
        webContentsId: 2
      })
      await expect(okSecondary.durable).resolves.toEqual({ ok: true })
      await expect(service.awaitPending()).resolves.toEqual({ ok: false })

      // An older in-flight failure settling after a newer success on the same window does not re-dirty it.
      let resolveOldFail: ((res: ShutdownCheckpointResult) => void) | undefined
      nextResult = () =>
        new Promise<ShutdownCheckpointResult>((resolve) => {
          resolveOldFail = resolve
        })
      const slowFail = service.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 1 })
      await vi.waitFor(() => expect(resolveOldFail).toBeDefined())
      nextResult = async () => ({ ok: true })
      const newerSuccess = service.stage(emptyCapture, 'main', {
        windowKey: 'main',
        webContentsId: 1
      })
      await expect(newerSuccess.durable).resolves.toEqual({ ok: true })
      resolveOldFail!({ ok: false })
      await expect(slowFail.durable).resolves.toEqual({ ok: false })
      await expect(service.awaitPending()).resolves.toEqual({ ok: true })

      // Many ephemeral windows that save and succeed leave no retained failure records.
      for (let i = 0; i < 25; i++) {
        const res = service.stage(emptyCapture, `ephemeral-${i}`, {
          windowKey: `ephemeral-${i}`,
          webContentsId: 100 + i
        })
        await expect(res.durable).resolves.toEqual({ ok: true })
      }
      await expect(service.awaitPending()).resolves.toEqual({ ok: true })
    } finally {
      pair.dispose()
    }
  })

  it('reports timed-out saves as ok:false and logs timeouts at quit drain without hanging', async () => {
    const pair = createPairedCheckpointHarness(() => new Promise(() => {}))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Stage deadline timeout -> durable ok:false (keeps window-close veto) and logged at quit.
      const fastTimeoutService = createBackendShutdownCheckpointService(pair.client, 30)
      const timedOut = fastTimeoutService.stage(emptyCapture, 'main', {
        windowKey: 'main',
        webContentsId: 3
      })
      await expect(timedOut.durable).resolves.toEqual({ ok: false })
      await expect(fastTimeoutService.awaitPending()).resolves.toEqual({ ok: false })

      await drainBackendShutdownCheckpoint(() => fastTimeoutService.awaitPending(), 200)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('was not confirmed before the backend stopped')
      )

      // Quit drain deadline timeout when save takes longer than quit's drain window.
      errorSpy.mockClear()
      const slowService = createBackendShutdownCheckpointService(pair.client, 5_000)
      slowService.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 4 })
      await drainBackendShutdownCheckpoint(() => slowService.awaitPending(), 30)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('was not confirmed before the backend stopped')
      )
    } finally {
      pair.dispose()
    }
  })

  it.each([10, 100])(
    'leaves 0 kept entries after %i closed secondary windows with failed saves and still logs one quit failure',
    async (windowCount) => {
      const kinds: readonly FullAppWindowKind[] = ['workspace', 'tab', 'project', 'bot']
      const pair = createPairedCheckpointHarness(async () => ({ ok: false }))
      const service = createBackendShutdownCheckpointService(pair.client)
      const bridge = createBackendWindowHostBridge({
        backend: pair.client,
        nativeSettings: null,
        isQuitting: () => false,
        onWindowUnregistered: (windowKey) => service.onWindowClosed(windowKey)
      })
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        for (let i = 0; i < windowCount; i++) {
          const kind = kinds[i % kinds.length]
          const windowKey = `${kind}-${i}`
          const win = registerFakeWindow(kind, windowKey)
          const res = service.stage(emptyCapture, windowKey, {
            windowKey,
            windowKind: kind,
            webContentsId: win.webContents.id
          })
          await expect(res.durable).resolves.toEqual({ ok: false })
          win.closeAndDestroy()
        }
        expect(service.trackedWindowCount()).toBe(0)
        await expect(service.awaitPending()).resolves.toEqual({ ok: false })
        await drainBackendShutdownCheckpoint(() => service.awaitPending(), 200)
        expect(errorSpy).toHaveBeenCalledTimes(1)
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('was not confirmed before the backend stopped')
        )
      } finally {
        bridge.dispose()
        pair.dispose()
      }
    }
  )

  it('handles settle-before-close, close-before-settle, and open-window retry across real ports', async () => {
    let nextResult: () => Promise<ShutdownCheckpointResult> = async () => ({ ok: false })
    const pair = createPairedCheckpointHarness(() => nextResult())
    const service = createBackendShutdownCheckpointService(pair.client)
    const bridge = createBackendWindowHostBridge({
      backend: pair.client,
      nativeSettings: null,
      isQuitting: () => false,
      onWindowUnregistered: (windowKey) => service.onWindowClosed(windowKey)
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Vetoed close / reload: window stays open, failure stays tracked, retry success clears it.
      const retryWin = registerFakeWindow('workspace', 'ws-retry')
      const failedAttempt = service.stage(emptyCapture, 'ws-retry', {
        windowKey: 'ws-retry',
        windowKind: 'workspace',
        webContentsId: retryWin.webContents.id
      })
      await expect(failedAttempt.durable).resolves.toEqual({ ok: false })
      expect(service.trackedWindowCount()).toBe(1)
      nextResult = async () => ({ ok: true })
      const retrySuccess = service.stage(emptyCapture, 'ws-retry', {
        windowKey: 'ws-retry',
        windowKind: 'workspace',
        webContentsId: retryWin.webContents.id
      })
      await expect(retrySuccess.durable).resolves.toEqual({ ok: true })
      expect(service.trackedWindowCount()).toBe(0)
      await expect(service.awaitPending()).resolves.toEqual({ ok: true })
      retryWin.closeAndDestroy()

      // Close-before-settle (success): quit still waits for in-flight save, then drops entry cleanly.
      let resolveCloseOk: ((result: ShutdownCheckpointResult) => void) | undefined
      nextResult = () =>
        new Promise<ShutdownCheckpointResult>((resolve) => {
          resolveCloseOk = resolve
        })
      const closeOkWin = registerFakeWindow('tab', 'tab-close-ok')
      const closeOkStage = service.stage(emptyCapture, 'tab-close-ok', {
        windowKey: 'tab-close-ok',
        windowKind: 'tab',
        webContentsId: closeOkWin.webContents.id
      })
      await vi.waitFor(() => expect(resolveCloseOk).toBeDefined())
      closeOkWin.closeAndDestroy()
      expect(service.trackedWindowCount()).toBe(1)

      let pendingResolved = false
      const pendingOk = service.awaitPending().then((res) => {
        pendingResolved = true
        return res
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(pendingResolved).toBe(false)

      resolveCloseOk!({ ok: true })
      await expect(closeOkStage.durable).resolves.toEqual({ ok: true })
      await expect(pendingOk).resolves.toEqual({ ok: true })
      expect(service.trackedWindowCount()).toBe(0)

      // Close-before-settle (failure): quit waits for in-flight save, folds failure, drops entry.
      let resolveCloseFail: ((result: ShutdownCheckpointResult) => void) | undefined
      nextResult = () =>
        new Promise<ShutdownCheckpointResult>((resolve) => {
          resolveCloseFail = resolve
        })
      const closeFailWin = registerFakeWindow('bot', 'bot-close-fail')
      const closeFailStage = service.stage(emptyCapture, 'bot-close-fail', {
        windowKey: 'bot-close-fail',
        windowKind: 'bot',
        webContentsId: closeFailWin.webContents.id
      })
      await vi.waitFor(() => expect(resolveCloseFail).toBeDefined())
      closeFailWin.closeAndDestroy()
      expect(service.trackedWindowCount()).toBe(1)

      let failPendingResolved = false
      const pendingFail = service.awaitPending().then((res) => {
        failPendingResolved = true
        return res
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(failPendingResolved).toBe(false)

      resolveCloseFail!({ ok: false })
      await expect(closeFailStage.durable).resolves.toEqual({ ok: false })
      await expect(pendingFail).resolves.toEqual({ ok: false })
      expect(service.trackedWindowCount()).toBe(0)

      // Settle-before-close (failure): tracked while open, folded on close.
      nextResult = async () => ({ ok: false })
      const settleFirstWin = registerFakeWindow('project', 'proj-settle-first')
      const settleFirstStage = service.stage(emptyCapture, 'proj-settle-first', {
        windowKey: 'proj-settle-first',
        windowKind: 'project',
        webContentsId: settleFirstWin.webContents.id
      })
      await expect(settleFirstStage.durable).resolves.toEqual({ ok: false })
      expect(service.trackedWindowCount()).toBe(1)
      settleFirstWin.closeAndDestroy()
      expect(service.trackedWindowCount()).toBe(0)

      await drainBackendShutdownCheckpoint(() => service.awaitPending(), 200)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('was not confirmed before the backend stopped')
      )
    } finally {
      bridge.dispose()
      pair.dispose()
    }
  })

  it('keeps the main window entry across close and reopen so a later success clears its failure', async () => {
    let nextResult: () => Promise<ShutdownCheckpointResult> = async () => ({ ok: false })
    const pair = createPairedCheckpointHarness(() => nextResult())
    const service = createBackendShutdownCheckpointService(pair.client)
    const bridge = createBackendWindowHostBridge({
      backend: pair.client,
      nativeSettings: null,
      isQuitting: () => false,
      onWindowUnregistered: (windowKey) => service.onWindowClosed(windowKey)
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const firstMain = registerFakeWindow('main', MAIN_WINDOW_KEY)
      const firstFail = service.stage(emptyCapture, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        windowKind: 'main',
        webContentsId: firstMain.webContents.id
      })
      await expect(firstFail.durable).resolves.toEqual({ ok: false })
      firstMain.closeAndDestroy()
      // Main keeps its one stable entry instead of folding into the permanent closed-window flag.
      expect(service.trackedWindowCount()).toBe(1)
      await expect(service.awaitPending()).resolves.toEqual({ ok: false })

      const reopenedMain = registerFakeWindow('main', MAIN_WINDOW_KEY)
      nextResult = async () => ({ ok: true })
      const retryOk = service.stage(emptyCapture, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        windowKind: 'main',
        webContentsId: reopenedMain.webContents.id
      })
      await expect(retryOk.durable).resolves.toEqual({ ok: true })
      expect(service.trackedWindowCount()).toBe(0)
      await expect(service.awaitPending()).resolves.toEqual({ ok: true })

      await drainBackendShutdownCheckpoint(() => service.awaitPending(), 200)
      expect(errorSpy).not.toHaveBeenCalled()
      reopenedMain.closeAndDestroy()
    } finally {
      bridge.dispose()
      pair.dispose()
    }
  })

  it('waits at quit for an older in-flight save after a newer same-window save fails, without letting the older result override the newer failure', async () => {
    let resolveOlder: ((result: ShutdownCheckpointResult) => void) | undefined
    let nextResult: () => Promise<ShutdownCheckpointResult> = () =>
      new Promise<ShutdownCheckpointResult>((resolve) => {
        resolveOlder = resolve
      })
    const pair = createPairedCheckpointHarness(() => nextResult())
    const service = createBackendShutdownCheckpointService(pair.client, 5_000)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const older = service.stage(emptyCapture, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        webContentsId: 11
      })
      await vi.waitFor(() => expect(resolveOlder).toBeDefined())

      nextResult = async () => ({ ok: false })
      const newerFail = service.stage(emptyCapture, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        webContentsId: 11
      })
      await expect(newerFail.durable).resolves.toEqual({ ok: false })

      // Quit must still wait for the older in-flight save even though the newer save already failed.
      let drainDone = false
      const drain = drainBackendShutdownCheckpoint(() => service.awaitPending(), 5_000).then(() => {
        drainDone = true
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(drainDone).toBe(false)

      // Even when the older save succeeds late, it must not clear the newer failure.
      resolveOlder!({ ok: true })
      await expect(older.durable).resolves.toEqual({ ok: true })
      await drain
      expect(drainDone).toBe(true)
      await expect(service.awaitPending()).resolves.toEqual({ ok: false })
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('was not confirmed before the backend stopped')
      )

      // And if an older superseded save hangs, quit drain still bounds it within the same deadline.
      errorSpy.mockClear()
      let hungOlderReceived = false
      nextResult = () => {
        hungOlderReceived = true
        return new Promise<ShutdownCheckpointResult>(() => {})
      }
      service.stage(emptyCapture, 'ws-hung-older', {
        windowKey: 'ws-hung-older',
        webContentsId: 12
      })
      await vi.waitFor(() => expect(hungOlderReceived).toBe(true))
      nextResult = async () => ({ ok: false })
      const newerFailHung = service.stage(emptyCapture, 'ws-hung-older', {
        windowKey: 'ws-hung-older',
        webContentsId: 12
      })
      await expect(newerFailHung.durable).resolves.toEqual({ ok: false })
      await drainBackendShutdownCheckpoint(() => service.awaitPending(), 30)
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Timed out waiting for backend shutdown checkpoint')
      )
    } finally {
      pair.dispose()
    }
  })
})

describe('backend-owned will-quit checkpoint drain ordering and failure logging', () => {
  it('awaits pending backend shutdown checkpoint before calling backend.stop() without error on success', async () => {
    const order: string[] = []
    let resolveCheckpoint!: (value: ShutdownCheckpointResult) => void
    const pair = createPairedCheckpointHarness(
      () =>
        new Promise<ShutdownCheckpointResult>((resolve) => {
          resolveCheckpoint = resolve
        })
    )
    const service = createBackendShutdownCheckpointService(pair.client)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const staged = service.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 7 })
      expect(staged.staged).toEqual({ ok: true })

      quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = async () => {
        const res = await service.awaitPending()
        order.push('checkpoint-drained')
        return res
      }
      quitMocks.mainProcessState.backend = {
        stop: async () => {
          order.push('backend-stop')
        }
      }

      vi.resetModules()
      const { installMainProcessQuitHandlers } =
        await import('../../startup/quit/main-process-quit')
      installMainProcessQuitHandlers()

      const preventDefault = vi.fn()
      electron.app.emit('will-quit', { preventDefault })
      expect(preventDefault).toHaveBeenCalledTimes(1)

      await Promise.resolve()
      await Promise.resolve()
      expect(order).toEqual([])

      resolveCheckpoint({ ok: true })
      await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledTimes(1))
      expect(order).toEqual(['checkpoint-drained', 'backend-stop'])
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      pair.dispose()
    }
  })

  it('logs an already-settled failed save at will-quit and still stops backend', async () => {
    const pair = createPairedCheckpointHarness(async () => ({ ok: false }))
    const service = createBackendShutdownCheckpointService(pair.client)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stopSpy = vi.fn(async () => {})
    try {
      const staged = service.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 8 })
      await expect(staged.durable).resolves.toEqual({ ok: false })

      quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = () =>
        service.awaitPending()
      quitMocks.mainProcessState.backend = { stop: stopSpy }

      vi.resetModules()
      const { installMainProcessQuitHandlers } =
        await import('../../startup/quit/main-process-quit')
      installMainProcessQuitHandlers()

      electron.app.emit('will-quit', { preventDefault: vi.fn() })
      await vi.waitFor(() => expect(electron.app.quit).toHaveBeenCalledTimes(1))
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('was not confirmed before the backend stopped')
      )
      expect(stopSpy).toHaveBeenCalledTimes(1)
    } finally {
      pair.dispose()
    }
  })
})
