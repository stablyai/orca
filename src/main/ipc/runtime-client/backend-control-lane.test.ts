import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeCoreIpcNotifyParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from '../../../shared/backend/backend-window-host-contract'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendWindowHostBridge } from '../../window/ownership/backend-window-host-bridge'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { createBackendShutdownCheckpointService } from './backend-shutdown-checkpoint'
import { installBackendWindowGraphLifecycle } from './backend-window-graph-lifecycle'
import { installBackendWorktreeVisibility } from './backend-worktree-visibility'

const mocks = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
}))

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    ipcMain: {
      handle: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        mocks.ipcHandles.set(ch, fn)
      }),
      on: vi.fn(),
      removeListener: vi.fn(),
      removeHandler: vi.fn((ch: string) => {
        mocks.ipcHandles.delete(ch)
      }),
      removeAllListeners: vi.fn()
    },
    BrowserWindow: { getAllWindows: () => [] },
    webContents: { fromId: () => null },
    powerMonitor: Object.assign(new EE(), { isOnBatteryPower: () => false })
  }
})

vi.mock('../../i18n/main-i18n', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return { mainI18n: new EE(), translateMain: (_k: string, fb: string) => fb }
})

const nodePort = (p: MessageChannel['port1']): BackendPort => ({
  postMessage: (m) => p.postMessage(m),
  onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
  onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
  close: () => p.close()
})

function registerFullWindow(id: number, windowKey: string) {
  const mainFrame = { id: `frame-${id}` }
  const wcEmitter = new EventEmitter()
  const winEmitter = new EventEmitter()
  const webContents = Object.assign(wcEmitter, {
    id,
    mainFrame,
    isDestroyed: () => false,
    getURL: () => 'http://localhost:5173/index.html',
    isLoadingMainFrame: () => false,
    send: vi.fn()
  })
  const win = Object.assign(winEmitter, {
    id: id * 10,
    webContents,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry and forwarders read only the supplied BrowserWindow subset.
  registerAppWindow(win as unknown as BrowserWindow, {
    kind: windowKey === MAIN_WINDOW_KEY ? 'main' : 'workspace',
    restore: 'none',
    windowKey
  })
  return { win, webContents, event: { sender: webContents, senderFrame: mainFrame } }
}

function createPairedRuntimePorts() {
  const coreIpc = createBackendCoreIpcHost()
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
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeCoreIpcNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
        return null
      }
      throw new Error(`Unexpected method: ${method}`)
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
    coreIpc,
    mainRpc,
    client,
    dispose() {
      backendRpc.close()
      mainRpc.close()
      coreIpc.dispose()
    }
  }
}

describe('backend runtime-control lane over paired MessagePorts', () => {
  beforeEach(() => {
    mocks.ipcHandles.clear()
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('delivers control-lane calls while 256 ordinary runtime-ipc calls are held open and leaves no second route on runtime-ipc', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const seenNotifies: string[] = []
    const mainWin = registerFullWindow(11, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('stats:summary', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('ordinary-done'))
      })
    })
    pair.coreIpc.registrar.handle('repos:list', () => [])
    pair.coreIpc.registrar.handle('session:patch', () => ({ ok: true }))
    pair.coreIpc.registrar.handle('ui:set', () => ({ ok: true }))
    pair.coreIpc.registrar.handle('runtime:syncWindowGraph', () => ({
      authoritativeWindowId: mainWin.win.id,
      graphStatus: 'ready'
    }))
    pair.coreIpc.registrar.handle(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL, () => ({ ok: true }))
    pair.coreIpc.registrar.handle(BACKEND_WINDOW_HOST_CORE_CHANNEL, () => ({
      claims: [],
      ownerByWorkspace: {}
    }))
    pair.coreIpc.registrar.on('window:graphLifecycle', () => seenNotifies.push('graphLifecycle'))
    pair.coreIpc.registrar.on('window:visibility', () => seenNotifies.push('visibility'))

    const coreForwarder = createBackendCoreIpcForwarder(pair.client, {
      trackSender: () => {},
      getBackendIncarnation: () => 'inc-1'
    })
    coreForwarder.register()
    const checkpoints = createBackendShutdownCheckpointService(pair.client)
    const lifecycle = installBackendWindowGraphLifecycle(pair.client)
    const visibility = installBackendWorktreeVisibility(pair.client)
    const windowHostBridge = createBackendWindowHostBridge({
      backend: pair.client,
      nativeSettings: null,
      isQuitting: () => false
    })

    try {
      // Saturate ordinary runtime-ipc with 256 held-open invokes.
      const heldOrdinary = Array.from({ length: 256 }, () =>
        mocks.ipcHandles.get('stats:summary')!(mainWin.event)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))

      // 257th ordinary call rejects at the runtime-ipc limit.
      await expect(mocks.ipcHandles.get('repos:list')!(mainWin.event)).rejects.toThrow(
        /Too many runtime-ipc requests/
      )

      // Every control-lane call still succeeds while all 256 ordinary calls remain open.
      await expect(mocks.ipcHandles.get('session:patch')!(mainWin.event, {})).resolves.toEqual({
        ok: true
      })
      await expect(mocks.ipcHandles.get('ui:set')!(mainWin.event, {})).resolves.toEqual({
        ok: true
      })
      await expect(
        mocks.ipcHandles.get('runtime:syncWindowGraph')!(mainWin.event, {})
      ).resolves.toMatchObject({ graphStatus: 'ready' })
      await expect(
        checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
          windowKey: MAIN_WINDOW_KEY,
          webContentsId: mainWin.webContents.id
        }).durable
      ).resolves.toEqual({ ok: true })
      await expect(mocks.ipcHandles.get('ownership:get')!(mainWin.event)).resolves.toEqual({
        claims: [],
        ownerByWorkspace: {}
      })

      lifecycle.connectionChanged(true)
      visibility.connectionChanged(true)
      await vi.waitFor(() => {
        expect(seenNotifies).toContain('graphLifecycle')
        expect(seenNotifies).toContain('visibility')
      })

      // Release the 256 ordinary calls so runtime-ipc is free for schema-isolation checks.
      for (const release of releases) {
        release()
      }
      await expect(Promise.all(heldOrdinary)).resolves.toHaveLength(256)

      // No second route left on the ordinary lane for any control-lane channel.
      for (const ch of [
        'session:patch',
        'ui:set',
        'runtime:syncWindowGraph',
        BACKEND_WINDOW_HOST_CORE_CHANNEL,
        BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
      ]) {
        await expect(
          pair.mainRpc.call(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
            channel: ch,
            senderId: mainWin.webContents.id,
            args: []
          })
        ).rejects.toThrow()
      }
      for (const ch of ['window:visibility', 'window:graphLifecycle']) {
        await expect(
          pair.mainRpc.call(BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD, {
            channel: ch,
            senderId: 0,
            args: []
          })
        ).rejects.toThrow()
      }
      // Ordinary channels are also rejected on runtime-control.
      await expect(
        pair.mainRpc.call(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
          channel: 'repos:list',
          senderId: mainWin.webContents.id,
          args: []
        })
      ).rejects.toThrow()
      await expect(
        pair.mainRpc.call(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
          channel: 'agentStatus:drop',
          senderId: mainWin.webContents.id,
          args: []
        })
      ).rejects.toThrow()
    } finally {
      windowHostBridge.dispose()
      visibility.dispose()
      lifecycle.dispose()
      coreForwarder.dispose()
      pair.dispose()
    }
  })

  it('delivers earlier session and UI writes before the final save on the control lane while runtime-ipc is full', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const arrivalOrder: string[] = []
    const mainWin = registerFullWindow(22, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('stats:summary', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('done'))
      })
    })
    pair.coreIpc.registrar.handle('session:patch', () => {
      arrivalOrder.push('session:patch')
      return { ok: true }
    })
    pair.coreIpc.registrar.handle('ui:set', () => {
      arrivalOrder.push('ui:set')
      return { ok: true }
    })
    pair.coreIpc.registrar.handle(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL, () => {
      arrivalOrder.push('final-save')
      return { ok: true }
    })

    const coreForwarder = createBackendCoreIpcForwarder(pair.client, {
      trackSender: () => {},
      getBackendIncarnation: () => 'inc-1'
    })
    coreForwarder.register()
    const checkpoints = createBackendShutdownCheckpointService(pair.client)

    try {
      const heldOrdinary = Array.from({ length: 256 }, () =>
        mocks.ipcHandles.get('stats:summary')!(mainWin.event)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))

      const sessionWrite = mocks.ipcHandles.get('session:patch')!(mainWin.event, { patch: 1 })
      const uiWrite = mocks.ipcHandles.get('ui:set')!(mainWin.event, { sidebarOpen: false })
      const finalSave = checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        webContentsId: mainWin.webContents.id
      })

      await expect(Promise.all([sessionWrite, uiWrite, finalSave.durable])).resolves.toEqual([
        { ok: true },
        { ok: true },
        { ok: true }
      ])
      expect(arrivalOrder).toEqual(['session:patch', 'ui:set', 'final-save'])

      for (const release of releases) {
        release()
      }
      await Promise.all(heldOrdinary)
    } finally {
      coreForwarder.dispose()
      pair.dispose()
    }
  })
})
