import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '#shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeSubscribeParamsSchema
} from '#shared/backend/backend-runtime-contract'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from '#shared/backend/backend-window-host-contract'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION
} from '#shared/window-ownership/window-claims'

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

import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { installBackendWindowHost } from '../../backend/backend-window-host'
import { desktopRuntimeDispatchOptions } from '../../runtime/client/desktop-renderer-runtime-capabilities'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  registerBoundPty,
  storeOf
} from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendWindowHostRestore } from '../../window/ownership/backend-window-host-restore'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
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
  resetAppWindowRegistryForTests()
  vi.restoreAllMocks()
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

  it('holds window layout.subscribe across a backend restart until restored claims are installed so a second window gets no empty first snapshot', async () => {
    const WORKTREE_B = 'repo-1::/workspace-b'
    const TAB_A = '11111111-1111-4111-8111-111111111111'
    const LEAF_A = '22222222-2222-4222-8222-222222222222'
    const TAB_B = '33333333-3333-4333-8333-333333333333'
    const LEAF_B = '44444444-4444-4444-8444-444444444444'
    const { runtime } = setupLayoutOwnerRuntime()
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
    runtime.windowOwnership.setPorts({
      catalog: {
        getMembershipInput: () => ({ rows: [] }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([projectIdentityOf('local', 'repo-1')]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })
    const makeWindow = (id: number, kind: 'main' | 'workspace', windowKey: string) => {
      const webContents = new FakeWebContents(id * 10)
      const winEmitter = new EventEmitter()
      const win = {
        id,
        webContents,
        isDestroyed: () => webContents.isDestroyed(),
        on: winEmitter.on.bind(winEmitter),
        once: winEmitter.once.bind(winEmitter),
        off: winEmitter.off.bind(winEmitter)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry only reads webContents and window lifecycle hooks.
      registerAppWindow(win as unknown as Parameters<typeof registerAppWindow>[0], {
        kind,
        windowKey,
        restore: 'window-list'
      })
      return {
        sender: webContents,
        event: { sender: webContents, senderFrame: webContents.mainFrame }
      }
    }

    const mainWin = makeWindow(51, 'main', MAIN_WINDOW_KEY)
    const secWin = makeWindow(52, 'workspace', 'ws-secondary')
    const snapshotSpy = vi.spyOn(appWindowList, 'snapshot').mockReturnValue([
      {
        windowKey: 'ws-secondary',
        kind: 'workspace',
        bounds: null,
        display: null,
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [{ kind: 'workspace', hostId: 'local', workspaceKey: WORKTREE_B }],
          view: {
            activeWorkspace: { hostId: 'local', workspaceKey: WORKTREE_B },
            activeRepoId: null
          }
        }
      }
    ])
    const coreHost = createBackendCoreIpcHost()
    const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
    let releaseRestore!: () => void
    const restoreGate = new Promise<void>((resolve) => {
      releaseRestore = resolve
    })
    let noteRestoreStarted!: () => void
    const restoreStarted = new Promise<void>((resolve) => {
      noteRestoreStarted = resolve
    })
    const restore = createBackendWindowHostRestore({
      invoke: async (call) => {
        if (call.call === 'restore') {
          noteRestoreStarted()
          await restoreGate
        }
        return coreHost.invoke(
          BackendRuntimeControlInvokeParamsSchema.parse({
            channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
            senderId: 0,
            args: [call]
          }),
          new AbortController().signal
        )
      },
      isQuitting: () => false,
      clearStaleReaderIfNeeded: () => {}
    })
    const forwarder = createBackendRuntimeForwarder(
      {
        callRuntimeControl: async (method, params, signal) => {
          expect(method).toBe(BACKEND_RUNTIME_SUBSCRIBE_METHOD)
          const rpc = BackendRuntimeSubscribeParamsSchema.parse(params)
          await dispatcher.dispatchStreamingObjects(
            {
              id: rpc.subscriptionId,
              authToken: 'desktop-ipc',
              method: rpc.method,
              params: rpc.params
            },
            (response: RuntimeRpcResponse<unknown>) => {
              void forwarder.handleRuntimeControl(BACKEND_RUNTIME_STREAM_EVENT_METHOD, {
                connectionId: rpc.connectionId,
                subscriptionId: rpc.subscriptionId,
                response
              })
            },
            {
              ...desktopRuntimeDispatchOptions(
                rpc.connectionId,
                signal ?? new AbortController().signal
              ),
              windowKey: rpc.windowKey
            }
          )
          if (signal && !signal.aborted) {
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true })
            )
          }
          return null
        }
      },
      undefined,
      (signal) => restore.waitForLayoutRestore(signal)
    )
    const windowHost = installBackendWindowHost({
      runtime,
      registrar: coreHost.registrar,
      callHost: async () => null
    })
    forwarder.register()
    try {
      // Ordinary initial startup must not hold layout.subscribe.
      restore.onBackendConnectionChanged(true, 'inc-a')
      expect(restore.waitForLayoutRestore()).toBeUndefined()

      // Backend restart: arm hold on disconnect, subscribe before claims finish installing on inc-b.
      restore.onBackendConnectionChanged(false)
      restore.onBackendConnectionChanged(true, 'inc-b')
      await restoreStarted

      const subscribe = ipcState.handlers.get('runtime:subscribe')!
      subscribe(mainWin.event, { subscriptionId: 'sub-main', method: 'layout.subscribe' })
      subscribe(secWin.event, { subscriptionId: 'sub-sec', method: 'layout.subscribe' })
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }
      expect(mainWin.sender.sent).toHaveLength(0)
      expect(secWin.sender.sent).toHaveLength(0)

      releaseRestore()
      await vi.waitFor(() => {
        expect(mainWin.sender.sent.length).toBeGreaterThan(0)
        expect(secWin.sender.sent.length).toBeGreaterThan(0)
      })
      expect(secWin.sender.sent[0]?.payload).toMatchObject({
        ok: true,
        result: { type: 'snapshot', workspaces: [expect.objectContaining({ key: WORKTREE_B })] }
      })
      expect(mainWin.sender.sent[0]?.payload).toMatchObject({
        ok: true,
        result: { type: 'snapshot', workspaces: [expect.objectContaining({ key: WORKTREE_A })] }
      })
    } finally {
      snapshotSpy.mockRestore()
      forwarder.dispose()
      restore.dispose()
      windowHost.dispose()
      coreHost.dispose()
    }
  })

  it('ends layout.subscribe restart waits on no-secondary release, failed restore, window close, unsubscribe, second disconnect, and timeout', async () => {
    const registerWin = (id: number, kind: 'main' | 'workspace', windowKey: string) => {
      const sender = new FakeWebContents(id * 10)
      const winEmitter = new EventEmitter()
      const win = {
        id,
        webContents: sender,
        isDestroyed: () => sender.isDestroyed(),
        on: winEmitter.on.bind(winEmitter),
        once: winEmitter.once.bind(winEmitter),
        off: winEmitter.off.bind(winEmitter)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry only reads webContents and window lifecycle hooks.
      registerAppWindow(win as unknown as Parameters<typeof registerAppWindow>[0], {
        kind,
        windowKey,
        restore: 'window-list'
      })
      return { sender, event: { sender, senderFrame: sender.mainFrame } }
    }
    const mainWin = registerWin(61, 'main', MAIN_WINDOW_KEY)
    const secWin = registerWin(62, 'workspace', 'ws-sec-paths')
    const snapshotSpy = vi.spyOn(appWindowList, 'snapshot').mockReturnValue([])
    const subscribedIds: string[] = []
    let invokeImpl: () => Promise<unknown> = async () => null
    const restore = createBackendWindowHostRestore({
      invoke: () => invokeImpl(),
      isQuitting: () => false,
      clearStaleReaderIfNeeded: () => {}
    })
    const forwarder = createBackendRuntimeForwarder(
      {
        callRuntimeControl: async (method, params) => {
          if (method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
            subscribedIds.push(BackendRuntimeSubscribeParamsSchema.parse(params).subscriptionId)
          } else {
            expect(method).not.toBe(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD)
          }
          return null
        }
      },
      undefined,
      (signal) => restore.waitForLayoutRestore(signal)
    )
    forwarder.register()
    const subscribe = ipcState.handlers.get('runtime:subscribe')!
    const unsubscribe = ipcState.listeners.get('runtime:unsubscribe')![0]!
    try {
      restore.onBackendConnectionChanged(true, 'inc-0')

      // Nothing to restore: hold releases explicitly after finishRestore.
      restore.onBackendConnectionChanged(false)
      subscribe(mainWin.event, { subscriptionId: 'sub-empty', method: 'layout.subscribe' })
      expect(subscribedIds).toEqual([])
      restore.onBackendConnectionChanged(true, 'inc-1')
      await vi.waitFor(() => expect(subscribedIds).toEqual(['sub-empty']))

      // Call cancelled (unsubscribe) and window closed while waiting: clean exit, zero sends.
      restore.onBackendConnectionChanged(false)
      mainWin.sender.sent.length = 0
      secWin.sender.sent.length = 0
      subscribe(mainWin.event, { subscriptionId: 'sub-cancel', method: 'layout.subscribe' })
      subscribe(secWin.event, { subscriptionId: 'sub-close', method: 'layout.subscribe' })
      unsubscribe(mainWin.event, { subscriptionId: 'sub-cancel' })
      secWin.sender.destroy()
      await vi.waitFor(() => expect(forwarder.activeStreamCount()).toBe(0))
      expect(mainWin.sender.sent).toHaveLength(0)
      expect(secWin.sender.sent).toHaveLength(0)

      // Backend lost again during wait: stale waiter ends with backend_unavailable.
      subscribe(mainWin.event, { subscriptionId: 'sub-lost', method: 'layout.subscribe' })
      restore.onBackendConnectionChanged(false)
      await vi.waitFor(() => expect(mainWin.sender.sent).toHaveLength(1))
      expect(mainWin.sender.sent[0]?.payload).toMatchObject({
        ok: false,
        error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE }
      })

      // Failed restore: waiter ends with backend_unavailable and hold does not stay stuck.
      snapshotSpy.mockReturnValue([
        { windowKey: 'ws-sec-paths', kind: 'workspace', bounds: null, display: null }
      ])
      invokeImpl = async () => {
        throw new Error('restore boom')
      }
      mainWin.sender.sent.length = 0
      subscribe(mainWin.event, { subscriptionId: 'sub-fail', method: 'layout.subscribe' })
      restore.onBackendConnectionChanged(true, 'inc-2')
      await vi.waitFor(() => expect(mainWin.sender.sent).toHaveLength(1))
      expect(mainWin.sender.sent[0]?.payload).toMatchObject({
        ok: false,
        error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE }
      })
      expect(restore.waitForLayoutRestore()).toBeUndefined()

      // Missed-event safety timeout: never hangs when no reconnect/restore ever settles.
      vi.useFakeTimers()
      try {
        mainWin.sender.sent.length = 0
        restore.onBackendConnectionChanged(false)
        subscribe(mainWin.event, { subscriptionId: 'sub-timeout', method: 'layout.subscribe' })
        await vi.advanceTimersByTimeAsync(15_000)
        expect(mainWin.sender.sent).toHaveLength(1)
        expect(mainWin.sender.sent[0]?.payload).toMatchObject({
          ok: false,
          error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE }
        })
        expect(forwarder.activeStreamCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    } finally {
      snapshotSpy.mockRestore()
      forwarder.dispose()
      restore.dispose()
    }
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
