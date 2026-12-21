import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
} from '../../../shared/backend/backend-runtime-contract'
import type { RendererShutdownCapture } from '../../core-desktop/renderer-shutdown-checkpoint-service'
import { createBackendShutdownCheckpointService } from './backend-shutdown-checkpoint'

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
    awaitPendingBackendShutdownCheckpoint: (() => Promise<void>) | null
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

afterEach(() => {
  vi.useRealTimers()
  electron.app.removeAllListeners()
  electron.app.quit.mockReset()
  quitMocks.mainProcessState.backend = null
  quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = null
})

describe('createBackendShutdownCheckpointService', () => {
  it('returns staged ok synchronously and forwards durability to app:stageBeforeUnloadCheckpoint', async () => {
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
        method: BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        params: {
          channel: BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
          senderId: 42,
          args: [emptyCapture, 'main', writer]
        }
      }
    ])

    resolveRpc({ ok: true })
    await expect(result.durable).resolves.toEqual({ ok: true })
  })

  it('resolves durable ok:false cleanly on backend disconnect and timeout', async () => {
    const disconnected = createBackendShutdownCheckpointService({
      callRuntimeControl: () => Promise.reject(new Error('Orca backend disconnected'))
    })
    const disconnectStage = disconnected.stage(emptyCapture, 'main')
    expect(disconnectStage.staged).toEqual({ ok: true })
    await expect(disconnectStage.durable).resolves.toEqual({ ok: false })

    vi.useFakeTimers()
    let observedSignal: AbortSignal | undefined
    const slow = createBackendShutdownCheckpointService(
      {
        callRuntimeControl: (_method, _params, signal) => {
          observedSignal = signal
          return new Promise(() => {})
        }
      },
      1_000
    )
    const timeoutStage = slow.stage(emptyCapture, 'main')
    expect(timeoutStage.staged).toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(timeoutStage.durable).resolves.toEqual({ ok: false })
    expect(observedSignal?.aborted).toBe(true)
  })
})

describe('backend-owned will-quit checkpoint drain ordering', () => {
  it('awaits pending backend shutdown checkpoint before calling backend.stop()', async () => {
    const order: string[] = []
    let resolveCheckpoint!: (value: unknown) => void
    const service = createBackendShutdownCheckpointService({
      callRuntimeControl: () =>
        new Promise((resolve) => {
          resolveCheckpoint = resolve
        })
    })
    const staged = service.stage(emptyCapture, 'main', { windowKey: 'main', webContentsId: 7 })
    expect(staged.staged).toEqual({ ok: true })

    quitMocks.mainProcessState.awaitPendingBackendShutdownCheckpoint = async () => {
      await service.awaitPending()
      order.push('checkpoint-drained')
    }
    quitMocks.mainProcessState.backend = {
      stop: async () => {
        order.push('backend-stop')
      }
    }

    vi.resetModules()
    const { installMainProcessQuitHandlers } = await import('../../startup/quit/main-process-quit')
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
  })
})
