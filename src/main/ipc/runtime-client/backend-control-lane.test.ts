import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { createBackendShutdownCheckpointService } from './backend-shutdown-checkpoint'

const mocks = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  ipcListeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>()
}))

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    ipcMain: {
      handle: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        mocks.ipcHandles.set(ch, fn)
      }),
      on: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => void) => {
        const list = mocks.ipcListeners.get(ch) ?? []
        list.push(fn)
        mocks.ipcListeners.set(ch, list)
      }),
      removeListener: vi.fn(),
      removeHandler: vi.fn((ch: string) => {
        mocks.ipcHandles.delete(ch)
      }),
      removeAllListeners: vi.fn((ch: string) => {
        mocks.ipcListeners.delete(ch)
      })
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

function registerTestWindow(
  id: number,
  windowKey: string,
  kind: 'main' | 'dashboard' | 'space' = 'main'
) {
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
    kind,
    restore: 'none',
    windowKey
  })
  return { win, webContents, event: { sender: webContents, senderFrame: mainFrame } }
}

function createPairedRuntimePorts(
  onRuntimeCall?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
) {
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
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CALL_METHOD && onRuntimeCall) {
        const req = BackendRuntimeCallParamsSchema.parse(params)
        return onRuntimeCall(req.method, req.params, signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const client = {
    callRuntimeControl: (
      method: string,
      params: unknown,
      signal?: AbortSignal,
      options?: BackendPortRpcCallOptions
    ) => mainRpc.call(method, params, signal, options)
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
    mocks.ipcListeners.clear()
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('withholds switch authority from companion and unregistered windows', async () => {
    const { event } = registerTestWindow(32, MAIN_WINDOW_KEY)
    const received: unknown[] = []
    const forwarder = createBackendRuntimeForwarder({
      async callRuntimeControl(_method, params) {
        received.push(params)
        return null
      }
    })
    forwarder.register()
    try {
      const subscribe = mocks.ipcHandles.get('runtime:subscribe')!
      const request = {
        subscriptionId: 'chat',
        method: 'agentSession.subscribe',
        windowKey: 'fake'
      }
      subscribe(event, request)
      await mocks.ipcHandles.get('runtime:call')!(event, {
        method: 'agentSession.cancel',
        windowKey: 'fake'
      })
      resetAppWindowRegistryForTests()
      subscribe(event, { ...request, subscriptionId: 'unregistered' })
      expect(received[0]).toMatchObject({ method: request.method, windowKey: MAIN_WINDOW_KEY })
      expect(received[1]).toMatchObject({
        method: 'agentSession.cancel',
        windowKey: MAIN_WINDOW_KEY
      })
      expect(received[2]).toMatchObject({ method: request.method, windowKey: undefined })
      for (const companion of [
        registerTestWindow(34, 'dashboard', 'dashboard'),
        registerTestWindow(35, 'space', 'space')
      ]) {
        received.length = 0
        subscribe(companion.event, request)
        for (const method of ['agentSession.history', 'agentSession.cancel']) {
          await mocks.ipcHandles.get('runtime:call')!(companion.event, {
            method,
            windowKey: MAIN_WINDOW_KEY
          })
        }
        expect(received).toMatchObject([
          { method: request.method, windowKey: undefined },
          { method: 'agentSession.history', windowKey: undefined },
          { method: 'agentSession.cancel', windowKey: undefined }
        ])
      }
    } finally {
      forwarder.dispose()
    }
  })

  it('delivers settings, onboarding, cache, sort-order edits and final save in order while ordinary lane is full', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const arrivalOrder: string[] = []
    const mainWin = registerTestWindow(31, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('stats:summary', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('done'))
      })
    })
    for (const ch of [
      'settings:set',
      'onboarding:update',
      'cache:setGitHub',
      'worktrees:persistSortOrder'
    ]) {
      pair.coreIpc.registrar.handle(ch, () => {
        arrivalOrder.push(ch)
        return { ok: true }
      })
    }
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

      const results = await Promise.all([
        mocks.ipcHandles.get('settings:set')!(mainWin.event, {}),
        mocks.ipcHandles.get('onboarding:update')!(mainWin.event, {}),
        mocks.ipcHandles.get('cache:setGitHub')!(mainWin.event, {}),
        mocks.ipcHandles.get('worktrees:persistSortOrder')!(mainWin.event, {}),
        checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
          windowKey: MAIN_WINDOW_KEY,
          webContentsId: mainWin.webContents.id
        }).durable
      ])
      expect(results).toEqual([
        { ok: true },
        { ok: true },
        { ok: true },
        { ok: true },
        { ok: true }
      ])
      expect(arrivalOrder).toEqual([
        'settings:set',
        'onboarding:update',
        'cache:setGitHub',
        'worktrees:persistSortOrder',
        'final-save'
      ])

      for (const release of releases) {
        release()
      }
      await Promise.all(heldOrdinary)
    } finally {
      coreForwarder.dispose()
      pair.dispose()
    }
  })

  it('delivers an edit queued ahead of the final save in order when the control lane itself is full', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const arrivalOrder: string[] = []
    const mainWin = registerTestWindow(33, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('session:get', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('held'))
      })
    })
    pair.coreIpc.registrar.handle('session:patch', () => {
      arrivalOrder.push('session:patch')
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
      const heldControl = Array.from({ length: 256 }, () =>
        mocks.ipcHandles.get('session:get')!(mainWin.event)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))

      const queuedEdit = mocks.ipcHandles.get('session:patch')!(mainWin.event, { key: 'v' })
      const finalSave = checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        webContentsId: mainWin.webContents.id
      })

      for (const release of releases) {
        release()
      }
      await Promise.all(heldControl)
      await expect(Promise.all([queuedEdit, finalSave.durable])).resolves.toEqual([
        { ok: true },
        { ok: true }
      ])
      expect(arrivalOrder).toEqual(['session:patch', 'final-save'])
    } finally {
      coreForwarder.dispose()
      pair.dispose()
    }
  })
})
