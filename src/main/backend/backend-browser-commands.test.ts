import { mockBrowserManager } from '../browser/agent-browser/testing/agent-browser-bridge-test-harness'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_BROWSER_HOST,
  BACKEND_BROWSER_ROWS,
  BACKEND_RUNTIME_RPC_LIMITS
} from '#shared/backend/backend-runtime-contract'
import { handleBrowserCommand } from '../backend-desktop/backend-browser-command-handler'
import { AgentPageCommands } from '../browser/agent-browser/command-queue/agent-page-commands'
import { AgentPageQueues } from '../browser/agent-browser/command-queue/agent-page-queues'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import {
  browserCallLifetime,
  currentRpcCallRecord,
  runWithActiveRpcCaller
} from '../runtime/rpc/callers/active-call'
import { backendBrowserCommands } from './backend-browser-commands'

function wrap(port: MessagePort): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage(listener) {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose(listener) {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  }
}

function connect(commands: RuntimeBrowserCommands, onClose?: () => void) {
  const { port1, port2 } = new MessageChannel()
  const main: BackendPortRpc = new BackendPortRpc(
    wrap(port1),
    'main',
    (_method, params, signal, connection) =>
      handleBrowserCommand(params, signal, connection, async () => commands, main),
    onClose
  )
  const backend = new BackendPortRpc(wrap(port2), 'backend', async () => null)
  const proxy = backendBrowserCommands(backend, new AbortController().signal)
  return { main, backend, proxy }
}

it('cancels an evaluation without revoking the page and preserves coded failures', async () => {
  const started = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<boolean | undefined>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The channel invokes only these two commands.
  const commands = {
    browserEval: async (_: unknown, signal: AbortSignal) => {
      const connection = browserCallLifetime()
      started.resolve()
      signal.addEventListener('abort', () => cancelled.resolve(connection?.aborted), { once: true })
      await cancelled.promise
    },
    browserDownload: async () => {
      throw Object.assign(new Error('Missing directory'), { code: 'ENOENT' })
    }
  } as unknown as RuntimeBrowserCommands
  const { main, backend, proxy } = connect(commands)
  try {
    const cancel = new AbortController()
    const result = proxy
      .browserEval({ expression: '1' }, cancel.signal)
      .catch((error: unknown) => error)
    await started.promise
    cancel.abort()
    expect(await result).toBeInstanceOf(Error)
    expect(await cancelled.promise).toBe(false)
    await expect(proxy.browserDownload({ selector: 'a', path: 'missing' })).rejects.toMatchObject({
      code: 'ENOENT',
      message: 'Missing directory'
    })
  } finally {
    backend.close()
    main.close()
  }
})

it('preserves agent identity and prevents a queued action after the backend dies', async () => {
  const queues = new AgentPageQueues()
  const hold = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const actions: string[] = []
  queues.add('orca-tab-page', { execute: () => hold.promise, resolve: () => {}, reject: () => {} })
  const drained = queues.process('orca-tab-page')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the page queue is real, without a guest or helper.
  const page = new AgentPageCommands({
    queues,
    targets: { resolveCommandTarget: () => ({ browserPageId: 'page', webContentsId: 42 }) },
    sessions: { assertCommandAdmission: () => {} },
    refPages: { assertElementTargets: () => {} },
    browserManager: mockBrowserManager(),
    interceptRoutes: {
      deliverPageCommand: (_name: string, _target: unknown, _options: unknown, f: () => unknown) =>
        f()
    }
  } as unknown as ConstructorParameters<typeof AgentPageCommands>[0])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private channel receives only get and wait.
  const commands = {
    browserGet: async () => currentRpcCallRecord(),
    browserWait: () => {
      const queued = page.enqueueTargetedCommand(
        undefined,
        'page',
        async () => actions.push('ran'),
        { ensureSession: false }
      )
      waiting.resolve()
      return queued
    }
  } as unknown as RuntimeBrowserCommands
  const { main, backend, proxy } = connect(commands, closed.resolve)
  const agent = '00000000-1111-4222-8333-444444444444'
  try {
    await runWithActiveRpcCaller(
      { kind: 'local-cli' },
      async () => {
        expect(await proxy.browserGet({ what: 'title' })).toEqual({
          caller: { kind: 'local-cli' },
          agentSessionId: agent,
          clientInstanceId: 'desktop',
          mobileFiles: true,
          desktopBridgeRequester: { terminalHandle: 'term' }
        })
        const result = proxy.browserWait({ page: 'page' }).catch((error: unknown) => error)
        await waiting.promise
        backend.close()
        await closed.promise
        hold.resolve()
        await drained
        expect(await result).toBeInstanceOf(Error)
        expect(actions).toEqual([])
      },
      agent,
      'desktop',
      true,
      { terminalHandle: 'term' }
    )
  } finally {
    hold.resolve()
    backend.close()
    main.close()
  }
})

it('opens in the new owner when the workspace moves while its window is loading', async () => {
  const { getRuntimeDesktopSurface, setRuntimeDesktopSurface } =
    await import('../runtime/construction/runtime-desktop-surface')
  const { createBrowserTabInRenderer } =
    await import('../runtime/browser/tabs/browser-tab-renderer-create')
  const previous = getRuntimeDesktopSurface()
  let owner = 'first'
  setRuntimeDesktopSurface({
    ...previous,
    windowIdOfKey: (key) => (key === 'first' ? 2 : key === 'second' ? 3 : 1),
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    isBrowserTabsReady: (id) => id !== 2,
    whenBrowserTabsReady: async () => {
      owner = 'second'
      return true
    },
    requestRenderer: async <T>(id: number) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only tab creation requests reach this renderer.
      return { requestId: 'create', browserPageId: `window-${id}` } as T
    }
  })
  try {
    const host = {
      getAuthoritativeWindowId: () => 1,
      ownerWindowKeyForBrowserTarget: async () => owner
    }
    expect(
      await createBrowserTabInRenderer(host, 'about:blank', 'workspace', null, undefined)
    ).toEqual({ browserPageId: 'window-3' })
  } finally {
    setRuntimeDesktopSurface(previous)
  }
})

it('cancels evaluation while the workspace lookup is still held', async () => {
  const lookup = Promise.withResolvers<never>()
  const cancel = new AbortController()
  const commands = backendBrowserCommands(
    {
      call: async () => {
        throw new Error('unexpected forward')
      }
    },
    new AbortController().signal,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluation stops at the held workspace lookup.
    { getRuntimeId: () => 'core', resolveWorkspaceSelector: () => lookup.promise } as never
  )
  const result = commands.browserEval({ expression: '1', worktree: 'id:w' }, cancel.signal)
  cancel.abort(new Error('cancelled'))
  try {
    await expect(result).rejects.toThrow('cancelled')
  } finally {
    lookup.reject(new Error('late lookup failure'))
  }
})

it('delivers a page removal while browser workspace lookups are saturated', async () => {
  const { port1, port2 } = new MessageChannel()
  const hold = Promise.withResolvers<void>()
  const limits = {
    ...BACKEND_RUNTIME_RPC_LIMITS,
    channels: { ...BACKEND_RUNTIME_RPC_LIMITS.channels, 'runtime-browser': 1 },
    maxWaiting: 1
  }
  const main = new BackendPortRpc(wrap(port1), 'main', async () => null, undefined, undefined, {
    limits
  })
  const backend = new BackendPortRpc(
    wrap(port2),
    'backend',
    async (method, params) =>
      method === BACKEND_BROWSER_HOST ? hold.promise.then(() => null) : params,
    undefined,
    undefined,
    { limits }
  )
  const busy = Promise.all([main.call(BACKEND_BROWSER_HOST), main.call(BACKEND_BROWSER_HOST)])
  try {
    const removal = { pages: [['closed', null]] }
    await expect(main.call(BACKEND_BROWSER_ROWS, removal)).resolves.toEqual(removal)
  } finally {
    hold.resolve()
    await busy
    main.close()
    backend.close()
  }
})

it('ignores a stale disconnect and finishes a close interrupted by core loss', async () => {
  const { hostedRoute } = await import('../backend-desktop/backend-hosted-browser')
  const { hostedBrowserReady, hostedBrowserDisconnected } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const closing = Promise.withResolvers<void>()
  function boot(port: number) {
    const { port1, port2 } = new MessageChannel()
    const desktop = new BackendPortRpc(wrap(port1), 'desktop', async () => null)
    const core = new BackendPortRpc(wrap(port2), 'core', async (_, params, signal) => {
      if (params && typeof params === 'object' && 'op' in params && params.op === 'close') {
        closing.resolve()
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      }
      return { host: '127.0.0.1', port }
    })
    hostedBrowserReady(desktop)
    return () => {
      hostedBrowserDisconnected(desktop)
      desktop.close()
      core.close()
    }
  }
  const stopFirst = boot(4101)
  let stopNext: (() => void) | undefined
  const route = hostedRoute(
    { environmentId: 'server', pairingRevision: 1 },
    {
      authorityRuntimeId: 'runtime',
      authorityEpoch: 'epoch',
      browserHostClientId: 'client',
      browserHostGeneration: 1
    },
    { kind: 'native', runtimeId: 'runtime', revision: 1 },
    () => void route.close()
  )
  try {
    expect((await route.start()).port).toBe(4101)
    const endpoint = route.proxyEndpoint!
    stopNext = boot(4102)
    await route.reconnect()
    stopFirst()
    expect(endpoint.port).toBe(4102)
    const closed = route.close()
    await closing.promise
    stopNext()
    await closed
  } finally {
    stopNext?.()
    stopFirst()
  }
})

it('expires the lease if the replacement core never announces readiness', async () => {
  const { hostedLease } = await import('../backend-desktop/backend-hosted-browser')
  const { reconnectBrowserHostLeaseUntil } =
    await import('../browser/client-hosts/leases/browser-host-lease-reconnect-attempts')
  const { BrowserHostReconnectDelay } =
    await import('../browser/client-hosts/leases/browser-host-lease-reconnect-delay')
  vi.useFakeTimers()
  try {
    const retry = reconnectBrowserHostLeaseUntil({
      availability: hostedLease({ environmentId: 'server', pairingRevision: 1 }).availability,
      deadline: Date.now() + 15000,
      delay: new BrowserHostReconnectDelay(),
      retryDelayMs: 100,
      browserHostClientId: 'client',
      timeoutMs: 15000,
      isClosed: () => false,
      attach: async () => {
        throw new Error('attempt with no core')
      },
      canReconnect: () => false
    })
    const expired = expect(retry).rejects.toThrow('reconnect grace expired')
    await vi.advanceTimersByTimeAsync(15000)
    await expired
  } finally {
    vi.useRealTimers()
  }
})

it('forgets a server released between bootstrap and the first lease attach', async () => {
  const control = await import('../backend-desktop/backend-hosted-browser-control')
  const { createHostedBrowserSockets } = await import('./backend-hosted-browser')
  const { port1, port2 } = new MessageChannel()
  const desktop = new BackendPortRpc(wrap(port1), 'desktop', async () => null)
  const core: BackendPortRpc = new BackendPortRpc(
    wrap(port2),
    'core',
    async (method, params, signal) => (method === 'barrier' ? null : sockets.invoke(params, signal))
  )
  const release = control.registerHostedServer('server')
  const held = control.hostedBrowserServers()
  const sockets = createHostedBrowserSockets('', core, async () => false, held)
  try {
    expect([...sockets.heldBrowserEnvironments()]).toEqual(['server'])
    release()
    control.hostedBrowserReady(desktop)
    await desktop.call('barrier')
    expect([...sockets.heldBrowserEnvironments()]).toEqual([])
  } finally {
    control.hostedBrowserDisconnected(desktop)
    desktop.close()
    core.close()
    await sockets.dispose()
  }
})

it('stops a capture that finishes starting after its viewer cancelled', async () => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only capture startup crosses the real control port here.
  const commands = {
    browserStop: async () => undefined,
    browserScreencast: async () => {
      started.resolve()
      await finish.promise
      return {
        session: { done: stopped.promise, stop: stopped.resolve },
        ready: { type: 'ready', subscriptionId: 'sub', browserPageId: 'page', format: 'jpeg' }
      }
    }
  } as unknown as RuntimeBrowserCommands
  const { main, backend, proxy } = connect(commands)
  try {
    const cancel = new AbortController()
    const result = runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'phone' }, () =>
      proxy
        .browserScreencast(
          { page: 'page', format: 'jpeg' },
          {
            pairedDeviceId: 'phone',
            signal: cancel.signal,
            sendBinary: () => true
          }
        )
        .catch((error: unknown) => error)
    )
    await Promise.race([
      started.promise,
      result.then(() => {
        throw new Error('Capture never started')
      })
    ])
    cancel.abort()
    await expect(result).resolves.toMatchObject({ name: 'AbortError' })
    // Wait for the cancel to cross the port before the provider returns its handle.
    await proxy.browserStop({ page: 'page' })
    finish.resolve()
    await stopped.promise
  } finally {
    finish.resolve()
    backend.close()
    main.close()
  }
})
