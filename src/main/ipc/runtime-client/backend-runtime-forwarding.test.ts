import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeSubscribeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcState.handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcState.handlers.delete(channel)
    }),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      const list = ipcState.listeners.get(channel) ?? []
      list.push(listener)
      ipcState.listeners.set(channel, list)
    }),
    removeAllListeners: vi.fn((channel: string) => {
      ipcState.listeners.delete(channel)
    })
  }
}))

import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'
import { registerAppWindow } from '../../window/app-window-registry'
import { setDefaultProxySessionResolver } from '../../network/electron-default-proxy-session'

function nodePort(port: MessageChannel['port1']): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose: (listener) => {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  }
}

class FakeWebContents extends EventEmitter {
  readonly mainFrame = { id: 'main-frame' }
  readonly sent: { channel: string; payload: unknown }[] = []
  private destroyed = false

  constructor(readonly id: number) {
    super()
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload })
  }

  destroy(): void {
    this.destroyed = true
    this.emit('destroyed')
  }
}

function createRpcPair(
  backendHandler: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
) {
  const { port1, port2 } = new MessageChannel()
  let forwarderControl: ((method: string, params: unknown) => Promise<unknown>) | undefined
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async (method, params) => {
      if (!forwarderControl) {
        throw new Error('No forwarder handler')
      }
      return forwarderControl(method, params)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend-1',
    backendHandler,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const forwarder = createBackendRuntimeForwarder({
    callRuntimeControl: (method, params, signal, options) =>
      mainRpc.call(method, params, signal, options)
  })
  forwarderControl = forwarder.handleRuntimeControl
  forwarder.register()
  return {
    mainRpc,
    backendRpc,
    forwarder,
    closeAll: () => {
      forwarder.dispose()
      mainRpc.close()
      backendRpc.close()
    }
  }
}

afterEach(() => {
  ipcState.handlers.clear()
  ipcState.listeners.clear()
})

describe('createBackendRuntimeForwarder', () => {
  it("applies the backend's saved proxy to main's default session", async () => {
    const applied: { mode?: string; proxyRules?: string }[] = []
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'DIRECT',
      setProxy: async (config) => {
        applied.push(config)
      },
      closeAllConnections: async () => {}
    }))
    const pair = createRpcPair(async () => null)
    try {
      await pair.backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
        op: 'proxySettings',
        httpProxyUrl: 'http://proxy.test:3128',
        httpProxyBypassRules: ''
      })
      expect(applied.at(-1)).toMatchObject({ mode: 'fixed_servers' })
      expect(applied.at(-1)?.proxyRules).toContain('proxy.test:3128')
    } finally {
      pair.closeAll()
      setDefaultProxySessionResolver(null)
    }
  })

  it('forwards unary calls and settles mid-call backend death once with backend_unavailable and no replay', async () => {
    let callCount = 0
    let holdStarted!: () => void
    const held = new Promise<void>((resolve) => {
      holdStarted = resolve
    })
    const pair = createRpcPair(async (method, params, signal) => {
      if (method !== BACKEND_RUNTIME_CALL_METHOD) {
        return null
      }
      callCount += 1
      const req = BackendRuntimeCallParamsSchema.parse(params)
      if (req.method === 'status.get') {
        return {
          id: 'desktop-ipc',
          ok: true,
          result: { healthy: true },
          _meta: { runtimeId: 'rt-1' }
        } satisfies RuntimeRpcResponse<unknown>
      }
      holdStarted()
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      return null
    })

    const sender = new FakeWebContents(10)
    const callHandler = ipcState.handlers.get('runtime:call')!
    const okResult = await callHandler(
      { sender, senderFrame: sender.mainFrame },
      { method: 'status.get' }
    )
    expect(okResult).toEqual({
      id: 'desktop-ipc',
      ok: true,
      result: { healthy: true },
      _meta: { runtimeId: 'rt-1' }
    })

    const inFlight = callHandler(
      { sender, senderFrame: sender.mainFrame },
      { method: 'worktree.create' }
    )
    await held
    // Simulate backend SIGKILL mid-call.
    pair.backendRpc.close()
    const failed = RuntimeRpcEnvelopeSchema.parse(await inFlight)
    expect('_keepalive' in failed ? false : failed.ok).toBe(false)
    if (!('_keepalive' in failed) && !failed.ok) {
      expect(failed.error.code).toBe(BACKEND_RUNTIME_UNAVAILABLE_CODE)
    }
    expect(callCount).toBe(2)

    await expect(
      callHandler({ sender, senderFrame: { id: 'subframe' } }, { method: 'status.get' })
    ).rejects.toThrow('current main frame')
    pair.closeAll()
  })

  it('forwards caller windowKey on runtime:call for registered windows and omits it for unregistered senders', async () => {
    const receivedWindowKeys: (string | undefined)[] = []
    const pair = createRpcPair(async (method, params) => {
      if (method !== BACKEND_RUNTIME_CALL_METHOD) {
        return null
      }
      const req = BackendRuntimeCallParamsSchema.parse(params)
      receivedWindowKeys.push(req.windowKey)
      return {
        id: 'desktop-ipc',
        ok: true,
        result: { windowKey: req.windowKey ?? null },
        _meta: { runtimeId: 'rt-1' }
      } satisfies RuntimeRpcResponse<unknown>
    })

    const sender = new FakeWebContents(44)
    const callHandler = ipcState.handlers.get('runtime:call')!
    const fakeWindowRaw = Object.assign(new EventEmitter(), {
      id: 440,
      isDestroyed: () => sender.isDestroyed(),
      isFocused: () => false,
      webContents: sender
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal EventEmitter stub implementing only the BrowserWindow surface exercised by registerAppWindow.
    const fakeWindow = fakeWindowRaw as unknown as Electron.BrowserWindow

    try {
      await callHandler(
        { sender, senderFrame: sender.mainFrame },
        { method: 'window.claim', params: {} }
      )
      registerAppWindow(fakeWindow, {
        windowKey: 'workspace-win-2',
        kind: 'workspace',
        restore: 'window-list'
      })
      await callHandler(
        { sender, senderFrame: sender.mainFrame },
        { method: 'window.claim', params: {} }
      )
      expect(receivedWindowKeys).toEqual([undefined, 'workspace-win-2'])
    } finally {
      sender.destroy()
      pair.closeAll()
    }
  })

  it('forwards stream events, emits one backend_unavailable on crash, and cleans up on missed cancel reply or sender death', async () => {
    const cleanedConnections: string[] = []
    let ignoreCancelReply = false
    let streamStarted!: () => void
    let streamWait = new Promise<void>((resolve) => {
      streamStarted = resolve
    })
    const pair = createRpcPair(async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
        cleanedConnections.push(
          BackendRuntimeCleanupConnectionParamsSchema.parse(params).connectionId
        )
        return null
      }
      if (method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
        const req = BackendRuntimeSubscribeParamsSchema.parse(params)
        await pair.backendRpc.call(BACKEND_RUNTIME_STREAM_EVENT_METHOD, {
          connectionId: req.connectionId,
          subscriptionId: req.subscriptionId,
          response: {
            id: req.subscriptionId,
            ok: true,
            result: { seq: 1 },
            _meta: { runtimeId: 'rt-1' }
          }
        })
        streamStarted()
        if (ignoreCancelReply) {
          // Missed-event simulation: backend never resolves after abort.
          await new Promise<void>(() => {})
        }
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        )
        return null
      }
      return null
    })

    const sender = new FakeWebContents(20)
    const subscribe = ipcState.handlers.get('runtime:subscribe')!
    const unsubscribe = ipcState.listeners.get('runtime:unsubscribe')![0]

    // 1. Missed-event cleanup: unsubscribe releases stream immediately even if backend never replies.
    ignoreCancelReply = true
    expect(
      subscribe(
        { sender, senderFrame: sender.mainFrame },
        { subscriptionId: 'sub-missed', method: 'session.tabs.subscribe' }
      )
    ).toEqual({ subscribed: true })
    await streamWait
    expect(sender.sent).toHaveLength(1)
    expect(pair.forwarder.activeStreamCount()).toBe(1)

    unsubscribe({ sender }, { subscriptionId: 'sub-missed' })
    expect(pair.forwarder.activeStreamCount()).toBe(0)
    // Late event after unsubscribe must be dropped and no unavailable error emitted.
    await pair.forwarder.handleRuntimeControl(BACKEND_RUNTIME_STREAM_EVENT_METHOD, {
      connectionId: 'desktop-renderer:20:1',
      subscriptionId: 'sub-missed',
      response: { id: 'sub-missed', ok: true, result: { seq: 2 }, _meta: { runtimeId: 'rt-1' } }
    })
    expect(sender.sent).toHaveLength(1)

    // 2. Sender retirement aborts active streams and notifies connection cleanup.
    ignoreCancelReply = false
    streamWait = new Promise<void>((resolve) => {
      streamStarted = resolve
    })
    subscribe(
      { sender, senderFrame: sender.mainFrame },
      { subscriptionId: 'sub-retire', method: 'session.tabs.subscribe' }
    )
    await streamWait
    expect(pair.forwarder.activeStreamCount()).toBe(1)
    sender.emit('render-process-gone')
    expect(pair.forwarder.activeStreamCount()).toBe(0)
    await vi.waitFor(() => expect(cleanedConnections.length).toBeGreaterThanOrEqual(1))

    // 3. Backend death mid-stream delivers exactly one backend_unavailable frame.
    const sender2 = new FakeWebContents(21)
    streamWait = new Promise<void>((resolve) => {
      streamStarted = resolve
    })
    subscribe(
      { sender: sender2, senderFrame: sender2.mainFrame },
      { subscriptionId: 'sub-crash', method: 'session.tabs.subscribe' }
    )
    await streamWait
    expect(pair.forwarder.activeStreamCount()).toBe(1)
    pair.backendRpc.close()
    await vi.waitFor(() => expect(sender2.sent).toHaveLength(2))
    expect(pair.forwarder.activeStreamCount()).toBe(0)
    expect(sender2.sent[1]).toEqual({
      channel: 'runtime:subscription:sub-crash',
      payload: expect.objectContaining({
        id: 'sub-crash',
        ok: false,
        error: expect.objectContaining({ code: BACKEND_RUNTIME_UNAVAILABLE_CODE })
      })
    })
    pair.closeAll()
  })

  it('delivers 300-frame bursts in order without drops, suppresses duplicate error after ok:false, and sends zero idle probes on held subscriptions', async () => {
    const pings: unknown[] = []
    const { port1, port2 } = new MessageChannel()
    const basePort1 = nodePort(port1)
    const spyingPort1: BackendPort = {
      ...basePort1,
      postMessage: (message) => {
        if (message && typeof message === 'object' && 'ping' in message) {
          pings.push(message)
        }
        basePort1.postMessage(message)
      }
    }
    let forwarderControl: ((method: string, params: unknown) => Promise<unknown>) | undefined
    const mainRpc = new BackendPortRpc(
      spyingPort1,
      'desktop',
      async (method, params) => forwarderControl!(method, params),
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS, stallTimeoutMs: 50, probeTimeoutMs: 50 }
    )
    const backendRpc = new BackendPortRpc(
      nodePort(port2),
      'backend-1',
      async (method, params, signal) => {
        if (method !== BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
          return null
        }
        const req = BackendRuntimeSubscribeParamsSchema.parse(params)
        if (req.method === 'burst.subscribe') {
          let tail = Promise.resolve()
          for (let i = 0; i < 300; i += 1) {
            const seq = i
            tail = tail.then(async () => {
              if (!signal.aborted) {
                await backendRpc.call(
                  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
                  {
                    connectionId: req.connectionId,
                    subscriptionId: req.subscriptionId,
                    response: {
                      id: req.subscriptionId,
                      ok: true,
                      result: { seq },
                      _meta: { runtimeId: 'rt-1' }
                    }
                  },
                  signal
                )
              }
            })
          }
          await tail
        }
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        )
        return null
      },
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const forwarder = createBackendRuntimeForwarder({
      callRuntimeControl: (method, params, signal, options) =>
        mainRpc.call(method, params, signal, options)
    })
    forwarderControl = forwarder.handleRuntimeControl
    forwarder.register()

    const sender = new FakeWebContents(30)
    const subscribe = ipcState.handlers.get('runtime:subscribe')!
    subscribe(
      { sender, senderFrame: sender.mainFrame },
      { subscriptionId: 'sub-burst', method: 'burst.subscribe' }
    )
    await vi.waitFor(() => expect(sender.sent).toHaveLength(300))
    // Advance fake timers across 10 simulated quiet minutes: idleExempt subscription must emit zero pings.
    vi.useFakeTimers()
    try {
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(pings).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }

    // Delivering an ok:false frame followed by backend crash must not emit a second backend_unavailable frame.
    await forwarder.handleRuntimeControl(BACKEND_RUNTIME_STREAM_EVENT_METHOD, {
      connectionId: 'desktop-renderer:30:1',
      subscriptionId: 'sub-burst',
      response: {
        id: 'sub-burst',
        ok: false,
        error: { code: 'stream_failed', message: 'boom' },
        _meta: { runtimeId: 'rt-1' }
      }
    })
    backendRpc.close()
    await vi.waitFor(() => expect(forwarder.activeStreamCount()).toBe(0))
    expect(sender.sent).toHaveLength(301)

    forwarder.dispose()
    mainRpc.close()
    backendRpc.close()
  })
})

describe('desktop Store guard when backend owns core', () => {
  it('throws loudly if desktop main attempts to open the profile Store when ORCA_DESKTOP_CORE_OWNER=backend', async () => {
    const previous = process.env.ORCA_DESKTOP_CORE_OWNER
    process.env.ORCA_DESKTOP_CORE_OWNER = 'backend'
    try {
      vi.resetModules()
      const { createProfileStateStoreForStartup } =
        await import('../../persistence/profile-state/startup/profile-state-startup-authority')
      await expect(
        createProfileStateStoreForStartup({
          userDataPath: '/tmp/orca-unused-guard-test',
          dataFile: '/tmp/orca-unused-guard-test/data.json',
          databaseFile: '/tmp/orca-unused-guard-test/profile-state.db',
          profileId: 'default',
          runtime: 'desktop',
          storageAuthority: 'desktop'
        })
      ).rejects.toThrow('ORCA_DESKTOP_CORE_OWNER=backend')
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_DESKTOP_CORE_OWNER
      } else {
        process.env.ORCA_DESKTOP_CORE_OWNER = previous
      }
      vi.resetModules()
    }
  })
})
