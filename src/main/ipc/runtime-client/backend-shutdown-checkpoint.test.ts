import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_RUNTIME_RPC_LIMITS } from '../../../shared/backend/backend-runtime-contract'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import type {
  RendererShutdownCapture,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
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

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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
        expect.stringContaining('Backend shutdown checkpoint failed')
      )

      // Quit drain deadline timeout when save takes longer than quit's drain window.
      errorSpy.mockClear()
      const slowService = createBackendShutdownCheckpointService(pair.client, 5_000)
      slowService.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 4 })
      await drainBackendShutdownCheckpoint(() => slowService.awaitPending(), 30)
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
        expect.stringContaining('Backend shutdown checkpoint failed')
      )
      expect(stopSpy).toHaveBeenCalledTimes(1)
    } finally {
      pair.dispose()
    }
  })
})
