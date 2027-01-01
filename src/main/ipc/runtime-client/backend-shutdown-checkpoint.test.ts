import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema
} from '#shared/backend/backend-control-lane'
import { BACKEND_RUNTIME_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import type {
  RendererShutdownCapture,
  ShutdownCheckpointResult
} from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { resetAppWindowRegistryForTests } from '../../window/app-window-registry'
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
vi.mock('#shared/backend/desktop-core-owner-switch', () => ({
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
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store-worker-client', () => ({
  closeEnvironmentStore: () => Promise.resolve()
}))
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
    readRuntimeControl: mainRpc.call.bind(mainRpc),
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
  resetAppWindowRegistryForTests()
  electron.app.removeAllListeners()
  electron.app.quit.mockReset()
  quitMocks.mainProcessState.backend = null
  quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = null
})

describe('createBackendShutdownCheckpointService', () => {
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

  it('skips degraded emergency captures without RPC while backend was never ready, but still refuses unsaved editor text, prior failures, or a once-ready backend', async () => {
    const callRuntimeControl = vi.fn(async () => ({ ok: false }))
    const deadClient = {
      callRuntimeControl,
      readRuntimeControl: vi.fn(async () => ({ ok: false }))
    }
    let neverReady = true
    const service = createBackendShutdownCheckpointService(deadClient, 5_000, {
      canSkipNeverReadyCheckpoint: () => neverReady
    })

    // Emergency degraded capture (default activeView + default layout, no unsaved editor text):
    // answered ok without calling the backend so emergency defaults never overwrite saved state.
    const degradedCapture: RendererShutdownCapture = {
      sessions: [
        {
          state: {
            activeRepoId: null,
            activeWorktreeId: null,
            activeTabId: null,
            tabsByWorktree: {},
            terminalLayoutsByTabId: {}
          }
        }
      ],
      ui: { activeView: 'terminal' }
    }
    const skipped = service.stage(degradedCapture, MAIN_WINDOW_KEY)
    expect(skipped.staged).toEqual({ ok: true })
    await expect(skipped.durable).resolves.toEqual({ ok: true })
    await expect(service.awaitPending()).resolves.toEqual({ ok: true })
    expect(callRuntimeControl).not.toHaveBeenCalled()

    // Unsaved editor text must still go to the backend and fail when the backend is unavailable.
    const dirtyCapture: RendererShutdownCapture = {
      sessions: [
        {
          state: {
            activeRepoId: null,
            activeWorktreeId: null,
            activeTabId: null,
            tabsByWorktree: {},
            terminalLayoutsByTabId: {},
            openFilesByWorktree: {
              ws1: [
                {
                  filePath: '/repo/a.ts',
                  relativePath: 'a.ts',
                  worktreeId: 'ws1',
                  language: 'typescript',
                  dirtyDraftContent: 'unsaved'
                }
              ]
            }
          }
        }
      ],
      ui: { activeView: 'terminal' }
    }
    const dirtyResult = service.stage(dirtyCapture, MAIN_WINDOW_KEY)
    await expect(dirtyResult.durable).resolves.toEqual({ ok: false })
    expect(callRuntimeControl).toHaveBeenCalledTimes(1)

    // After a prior failed save, even a degraded capture is refused.
    const afterFailure = service.stage(degradedCapture, MAIN_WINDOW_KEY)
    await expect(afterFailure.durable).resolves.toEqual({ ok: false })
    await expect(service.awaitPending()).resolves.toEqual({ ok: false })
    expect(callRuntimeControl).toHaveBeenCalledTimes(2)

    // A once-ready backend never skips.
    const onceReadyService = createBackendShutdownCheckpointService(deadClient, 5_000, {
      canSkipNeverReadyCheckpoint: () => false
    })
    neverReady = false
    const refused = onceReadyService.stage(degradedCapture, MAIN_WINDOW_KEY)
    await expect(refused.durable).resolves.toEqual({ ok: false })
    expect(callRuntimeControl).toHaveBeenCalledTimes(3)
  })
})
