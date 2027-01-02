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
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeSubscribeParamsSchema,
  type BackendRuntimeCoreIpcHostParams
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

import type { BrowserWindow } from 'electron'
import { registerAppWindow } from '../../window/app-window-registry'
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

  constructor(
    readonly id: number,
    options?: { registered?: boolean; type?: string }
  ) {
    super()
    this.type = options?.type ?? 'window'
    if (options?.registered !== false) {
      const win = Object.assign(new EventEmitter(), {
        id,
        isDestroyed: () => this.destroyed,
        webContents: this
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry reads only id, isDestroyed, once, and webContents.
      registerAppWindow(win as unknown as BrowserWindow, {
        kind: 'workspace',
        restore: 'none',
        windowKey: `win-${id}-${Math.random()}`
      })
    }
  }

  private readonly type: string

  getType(): string {
    return this.type
  }

  getURL(): string {
    return 'file:///app/index.html'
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
    readRuntimeControl: mainRpc.call.bind(mainRpc),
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
      readRuntimeControl: mainRpc.call.bind(mainRpc),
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
it('forwards backend WSL stop notes preserving monotonic order across IPC lag and Date jumps', async () => {
  const [reask, actions, gate, scope, win] = await Promise.all([
    import('../../backend/backend-wsl-reask-ipc-registration'),
    import('./backend-desktop-host-actions'),
    import('../../wsl/discovery/wsl-background-distro-gate'),
    import('../../wsl/discovery/wsl-user-act-scope'),
    import('../../wsl/discovery/wsl-distro-stop-window')
  ])
  const sent: BackendRuntimeCoreIpcHostParams[] = []
  const registrar = { on: () => {}, removeListener: () => {} }
  const install = (notifyHost: (p: BackendRuntimeCoreIpcHostParams) => Promise<void>) =>
    reask.installBackendWslReask({ registrar, callHost: async () => false, notifyHost })
  const [d, op] = ['MainOrdered', 'wslDistroMayHaveStopped'] as const
  const note = gate.noteWslDistroMayHaveStopped
  const dispatch = (raw: unknown) => {
    const p = BackendRuntimeCoreIpcHostParamsSchema.parse(raw)
    return p.op === 'send' || p.op === 'plugin' ? null : actions.handleDesktopHostAction(p)
  }
  let [mono, wall, origin, pause] = [500_000, 1_700_000_000_000, 495_000, 0]
  const tick = () => (pause ? ((mono += pause), (pause = 0), mono - 100) : mono)
  const boom = (m: string) => () => {
    throw new Error(m)
  }
  vi.spyOn(Date, 'now').mockImplementation(() => wall)
  vi.spyOn(performance, 'now').mockImplementation(() => tick() - origin)
  vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => BigInt(tick()) * 1_000_000n)
  const recSeen: string[] = []
  const stopWinBoom = win.onWslDistroStopRecorded(boom('win'))
  const stopRec = win.onWslDistroStopRecorded((x) => void recSeen.push(x))
  const stopGateBoom = gate.onWslDistroGateNote((n) => {
    pause = n.distro === 'PauseSrc' ? 100 : pause
    throw new Error('gate')
  })
  const dispose = install(async (p) => void sent.push(p))
  try {
    gate.noteWslDistroWoken('NoLoop')
    win.recordWslDistroMayHaveStopped('RecA', { notify: true })
    note('StopA')
    note('ShellA', { shellExit: true })
    note('SeenA', { seen: true })
    const pre = { seen: true, disappeared: true, observedAt: performance.now() }
    ;[mono, wall, origin] = [500_050, wall + 50, 499_000]
    await scope.runAsWslUserAct(d, async () => {
      ;[mono, wall, origin] = [500_060, wall + 10, 495_000]
      note('PreSrc', pre)
      ;[mono, origin] = [500_000, 495_000]
      note('PauseSrc', pre)
      ;[mono, wall, origin] = [500_150, wall + 90, 499_000]
      for (const s of [sent[1], sent[4], sent[5]]) {
        await dispatch({ ...s, distro: d })
        expect(scope.isWslUserActFor(d)).toBe(true)
      }
      ;[mono, wall, origin] = [500_160, wall + 10, 495_000]
      note('PostSrc', { seen: true, disappeared: true, observedAt: 5_150 })
      ;[mono, wall, origin] = [500_170, wall + 1_010, 499_000]
      await dispatch({ ...sent.at(-1), distro: d })
      const got = [scope.isWslUserActFor(d), win.wslDistroSuspectedStopAt(d), recSeen]
      expect(got).toEqual([false, 1_150, ['RecA']])
      expect(sent.filter((p) => p.op === op && p.distro !== d)).toEqual([
        { op, distro: 'RecA', observedMonotonicMs: 500_000 },
        { op, distro: 'StopA', observedMonotonicMs: 500_000 },
        { op, distro: 'ShellA', shellExit: true, observedMonotonicMs: 500_000 },
        { op, distro: 'SeenA', seen: true, observedMonotonicMs: 500_000 },
        { op, distro: 'PreSrc', seen: true, disappeared: true, observedMonotonicMs: 500_000 },
        { op, distro: 'PauseSrc', seen: true, disappeared: true, observedMonotonicMs: 499_900 },
        { op, distro: 'PostSrc', seen: true, disappeared: true, observedMonotonicMs: 500_150 }
      ])
    })
  } finally {
    ;[dispose, stopGateBoom, stopRec, stopWinBoom].forEach((f) => f())
    vi.restoreAllMocks()
  }
  note('AfterDispose')
  expect(sent.every((p) => p.op !== op || p.distro !== 'AfterDispose')).toBe(true)
  const stopThrow = install(boom('sync notify boom'))
  expect(() => note('SyncThrow')).not.toThrow()
  stopThrow()
})
