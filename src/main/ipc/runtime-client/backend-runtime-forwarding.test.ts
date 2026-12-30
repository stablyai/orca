import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeSubscribeParamsSchema
} from '#shared/backend/backend-runtime-contract'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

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

describe('backend-to-main WSL stop-note forwarding', () => {
  it('forwards backend stop notes to main without looping and unsubscribes on dispose', async () => {
    const [{ installBackendWslReask }, { handleDesktopHostAction }, gate, scope, stopWindow] =
      await Promise.all([
        import('../../backend/backend-wsl-reask'),
        import('./backend-desktop-host-actions'),
        import('../../wsl/discovery/wsl-background-distro-gate'),
        import('../../wsl/discovery/wsl-user-act-scope'),
        import('../../wsl/discovery/wsl-distro-stop-window')
      ])
    const { BackendRuntimeCoreIpcHostParamsSchema } =
      await import('#shared/backend/backend-runtime-contract')

    const forwarded: unknown[] = []
    type Listener = Parameters<Parameters<typeof installBackendWslReask>[0]['registrar']['on']>[1]
    const listeners = new Map<string, Listener[]>()
    const registrar: Parameters<typeof installBackendWslReask>[0]['registrar'] = {
      on: (ch, fn) => {
        listeners.set(ch, [...(listeners.get(ch) ?? []), fn])
      },
      removeListener: (ch, fn) => {
        listeners.set(
          ch,
          (listeners.get(ch) ?? []).filter((candidate) => candidate !== fn)
        )
      }
    }
    const dispose = installBackendWslReask({
      registrar,
      callHost: async () => false,
      notifyHost: async (params) => {
        forwarded.push(params)
      }
    })
    try {
      // Woken notes must not forward back to main (zero feedback loop).
      gate.noteWslDistroWoken('NoLoopDistro')
      expect(forwarded).toEqual([])

      gate.noteWslDistroMayHaveStopped('BackendStopDistro')
      gate.noteWslDistroMayHaveStopped('BackendShellDistro', { shellExit: true })
      gate.noteWslDistroMayHaveStopped('BackendSeenDistro', { seen: true })
      gate.noteWslDistroMayHaveStopped('BackendDisappearedDistro', {
        seen: true,
        disappeared: true
      })
      expect(forwarded).toEqual([
        { op: 'wslDistroMayHaveStopped', distro: 'BackendStopDistro' },
        { op: 'wslDistroMayHaveStopped', distro: 'BackendShellDistro', shellExit: true },
        { op: 'wslDistroMayHaveStopped', distro: 'BackendSeenDistro', seen: true },
        {
          op: 'wslDistroMayHaveStopped',
          distro: 'BackendDisappearedDistro',
          seen: true,
          disappeared: true
        }
      ])

      // Main-side desktop host action parses via contract schema and revokes an active user act.
      const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse({
        op: 'wslDistroMayHaveStopped',
        distro: 'MainRevokedByBackend',
        seen: true,
        disappeared: true
      })
      expect(parsed.op).toBe('wslDistroMayHaveStopped')
      if (parsed.op !== 'send') {
        await scope.runAsWslUserAct('MainRevokedByBackend', async () => {
          expect(scope.isWslUserActFor('MainRevokedByBackend')).toBe(true)
          await handleDesktopHostAction(parsed)
          expect(scope.isWslUserActFor('MainRevokedByBackend')).toBe(false)
          expect(stopWindow.wslDistroSuspectedStopAt('MainRevokedByBackend')).toBeGreaterThan(0)
        })
      }
    } finally {
      dispose()
    }
    // After dispose, stop notes no longer invoke notifyHost.
    const countAfterDispose = forwarded.length
    gate.noteWslDistroMayHaveStopped('AfterDisposeDistro')
    expect(forwarded).toHaveLength(countAfterDispose)

    // Synchronous throw from notifyHost must be absorbed cleanly without breaking stop listeners.
    const disposeThrowing = installBackendWslReask({
      registrar,
      callHost: async () => false,
      notifyHost: () => {
        throw new Error('sync notify boom')
      }
    })
    try {
      expect(() => gate.noteWslDistroMayHaveStopped('SyncThrowDistro')).not.toThrow()
    } finally {
      disposeThrowing()
    }
  })
})
