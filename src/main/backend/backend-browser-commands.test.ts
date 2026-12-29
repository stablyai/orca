import { once } from 'node:events'
import { mockBrowserManager } from '../browser/agent-browser/testing/agent-browser-bridge-test-harness'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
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

it('ignores a stale close after a hosted page reclaims its port on a replacement core', async () => {
  const { hostedLease, hostedRoute } = await import('../backend-desktop/backend-hosted-browser')
  const { hostedBrowserReady, hostedBrowserEvent, hostedBrowserDisconnected } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const { createServer } = await import('node:net')
  const listener = createServer()
  let id = ''
  function boot() {
    const { port1, port2 } = new MessageChannel()
    const desktop = new BackendPortRpc(wrap(port1), 'desktop', async () => null)
    const core = new BackendPortRpc(wrap(port2), 'core', async (_, params) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the hosted adapters below send to this test port.
      const call = params as { id: string; op: string; port?: number }
      if (call.op === 'route') {
        id = call.id
        listener.listen(call.port ?? 0, '127.0.0.1')
        await once(listener, 'listening')
      }
      if (call.id !== id || !listener.listening) {
        throw new Error('Missing tunnel')
      }
      if (call.op === 'close') {
        listener.close()
        return null
      }
      const address = listener.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing address')
      }
      return { host: address.address, port: address.port }
    })
    hostedBrowserReady(desktop)
    return {
      desktop,
      stop() {
        hostedBrowserDisconnected(desktop)
        desktop.close()
        core.close()
        if (listener.listening) {
          listener.close()
        }
      }
    }
  }
  const first = boot()
  const server = { environmentId: 'server', pairingRevision: 1 }
  const route = hostedRoute(
    {
      op: 'route',
      ...server,
      lease: {
        authorityRuntimeId: 'runtime',
        authorityEpoch: 'epoch',
        browserHostClientId: 'client',
        browserHostGeneration: 1
      },
      executionHost: { kind: 'native', runtimeId: 'runtime', revision: 1 }
    },
    () => void route.close()
  )
  try {
    let staleLeaseClosed = false
    await expect(
      hostedLease(server)(
        'browser.clientHost.attach',
        {},
        1000,
        {
          onResponse() {},
          onError() {},
          onClose: () => {
            staleLeaseClosed = true
          }
        },
        {}
      )
    ).rejects.toThrow('Missing tunnel')
    const address = await route.start()
    const previous = id
    first.stop()
    expect(staleLeaseClosed).toBe(false)
    const next = boot()
    try {
      expect(await route.reconnect()).toEqual(address)
      expect(id).not.toBe(previous)
      hostedBrowserEvent(first.desktop, { op: 'closed', id: previous })
      hostedBrowserDisconnected(first.desktop)
      expect(await route.reconnect()).toEqual(address)
      await route.close()
      expect(listener.listening).toBe(false)
    } finally {
      next.stop()
    }
  } finally {
    first.stop()
  }
})

it('holds a rebound SSH partition until the replacement core confirms its listener', async () => {
  const { hostedRoute } = await import('../backend-desktop/backend-hosted-browser')
  const { hostedBrowserReady, hostedBrowserDisconnected } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const { installBrowserSessionRequestGate, removeBrowserSessionRequestGate } =
    await import('../browser/sessions/requests/browser-session-request-gate')
  const address = { host: '127.0.0.1', port: 42123 }
  const confirmation = Promise.withResolvers<typeof address>()
  let proxy = ''
  let gated = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The real request gate and route need only these session methods.
  const session = {
    async setProxy(config: Electron.ProxyConfig) {
      proxy = config.proxyRules ?? ''
    },
    async closeAllConnections() {},
    webRequest: {
      onBeforeRequest(listener: unknown) {
        gated = listener !== null
      }
    }
  } as Electron.Session
  function boot(reply: Promise<typeof address>, onOpen?: () => void) {
    const { port1, port2 } = new MessageChannel()
    const desktop = new BackendPortRpc(wrap(port1), 'desktop', async () => null)
    const core = new BackendPortRpc(wrap(port2), 'core', () => {
      onOpen?.()
      return reply
    })
    hostedBrowserReady(desktop)
    return () => {
      hostedBrowserDisconnected(desktop)
      desktop.close()
      core.close()
    }
  }
  const route = hostedRoute({ op: 'sshRoute', targetId: 'ssh' }, () => {})
  let stop = boot(Promise.resolve(address))
  installBrowserSessionRequestGate(session)
  try {
    await route.start()
    route.bindSession(session)
    stop()
    const started = Promise.withResolvers<void>()
    stop = boot(confirmation.promise, started.resolve)
    const opening = route.resume()
    await started.promise
    // A second prepare can write the remembered proxy just before binding again.
    await session.setProxy({ proxyRules: 'socks5://127.0.0.1:42123' })
    const release = route.bindSession(session)
    expect(proxy).toBe('socks5://127.0.0.1:0')
    expect(gated).toBe(true)
    stop()
    stop = boot(confirmation.promise)
    confirmation.resolve(address)
    await opening
    expect(proxy).toBe('socks5://127.0.0.1:42123')
    expect(gated).toBe(false)
    release()
  } finally {
    confirmation.resolve(address)
    stop()
    removeBrowserSessionRequestGate(session)
  }
})

it('replays pages changed while the core was down before accepting another page request', async () => {
  const { hostedBrowserReady, hostedBrowserDisconnected, hostedPagesChanged } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const { createHostedBrowserSockets } = await import('./backend-hosted-browser')
  const { port1, port2 } = new MessageChannel()
  const main = new BackendPortRpc(wrap(port1), 'main', async () => null)
  const core: BackendPortRpc = new BackendPortRpc(
    wrap(port2),
    'core',
    async (method, params, signal) => (method === 'barrier' ? null : sockets.invoke(params, signal))
  )
  const sockets = createHostedBrowserSockets('', core, async () => false)
  const pages = ['one', 'two']
  const read = () => ({ clientId: 'client', environments: [{ environmentId: 'server', pages }] })
  try {
    hostedPagesChanged(read)
    pages.shift()
    hostedBrowserReady(main)
    await main.call('barrier', {})
    expect(sockets.hostsBrowserPage('server', 'one')).toBe(false)
    expect(sockets.hostsBrowserPage('server', 'two')).toBe(true)
    expect(sockets.browserHostClientId('server')).toBe('client')
    pages.pop()
    hostedPagesChanged(read)
    await Promise.resolve()
    await main.call('barrier', {})
    expect(sockets.hostsBrowserPage('server', 'two')).toBe(false)
    expect([...sockets.heldBrowserEnvironments()]).toEqual(['server'])
  } finally {
    hostedBrowserDisconnected(main)
    await sockets.dispose()
    main.close()
    core.close()
  }
})

it('refuses a late bridge command instead of running it as an unrestricted desktop command', async () => {
  const { hostedBrowserReady, hostedBrowserDisconnected } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const { dispatchHostedBridgeCommand } = await import('../backend-desktop/backend-bridge-commands')
  const { runInRemoteCliBrowserScope, remoteCliBrowserScopeWorkspaceId } =
    await import('../runtime/desktop-browser-bridge/remote-cli-browser-scope')
  const { port1, port2 } = new MessageChannel()
  const runs: (string | undefined)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only browserEval is sent over this port.
  const commands = {
    browserEval: async () => runs.push(remoteCliBrowserScopeWorkspaceId())
  } as unknown as RuntimeBrowserCommands
  const main = new BackendPortRpc(wrap(port1), 'main', (_, request, signal, connection) =>
    handleBrowserCommand(request, signal, connection, async () => commands)
  )
  let late: unknown
  const core: BackendPortRpc = new BackendPortRpc(wrap(port2), 'core', async (_, call) => {
    if (!call || typeof call !== 'object' || !('commandId' in call)) {
      throw new Error('Missing scope')
    }
    late = { command: 'browserEval', args: [{ expression: '1' }], bridgeCommandId: call.commandId }
    return core.call('command', late)
  })
  try {
    hostedBrowserReady(main)
    await runInRemoteCliBrowserScope(
      'workspace',
      () => dispatchHostedBridgeCommand('browser.eval', {}),
      new AbortController().signal,
      undefined,
      undefined,
      { targetId: 'target', environmentId: 'server', hostLabel: 'host' }
    )
    await expect(core.call('command', late)).resolves.toMatchObject({
      ok: false,
      code: 'desktop_browser_bridge_unavailable'
    })
    expect(runs).toEqual(['workspace'])
  } finally {
    hostedBrowserDisconnected(main)
    main.close()
    core.close()
  }
})

it('does not act on a replacement page while automation is travelling through the core', async () => {
  const { hostedBrowserReady, hostedBrowserDisconnected } =
    await import('../backend-desktop/backend-hosted-browser-control')
  const { createBrowserAutomationRpc } = await import('../core-desktop/browser-automation-rpc')
  const { dispatchHostedPageAutomation } =
    await import('../backend-desktop/backend-bridge-commands')
  const { createHostedBrowserSockets } = await import('./backend-hosted-browser')
  const { OrcaRuntimeService } = await import('../runtime/orca-runtime')
  const { RpcDispatcher } = await import('../runtime/rpc/dispatcher')
  const { BROWSER_CORE_METHODS } = await import('../runtime/rpc/methods/browser/browser-core')
  const { port1, port2 } = new MessageChannel()
  let generation = 1
  const touched: number[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only browserEval is sent over this port.
  const commands = {
    browserEval: async () => touched.push(generation)
  } as unknown as RuntimeBrowserCommands
  const main = new BackendPortRpc(wrap(port1), 'main', (_, request, signal, connection) =>
    handleBrowserCommand(request, signal, connection, async () => commands)
  )
  const core: BackendPortRpc = new BackendPortRpc(wrap(port2), 'core', async (_, call, signal) => {
    generation++
    return sockets.invoke(call, signal, dispatcher)
  })
  const sockets = createHostedBrowserSockets('', core, async () => false)
  const proxy = backendBrowserCommands(core, new AbortController().signal)
  const dispatcher = new RpcDispatcher({
    runtime: Object.assign(new OrcaRuntimeService(), { browserEval: proxy.browserEval }),
    methods: BROWSER_CORE_METHODS
  })
  try {
    hostedBrowserReady(main)
    await expect(
      createBrowserAutomationRpc(dispatchHostedPageAutomation)(
        'browser.eval',
        { page: 'page', expression: '1' },
        true,
        new AbortController().signal,
        () => {
          if (generation !== 1) {
            throw new Error('page replaced')
          }
        }
      )
    ).rejects.toThrow('page replaced')
    expect(touched).toEqual([])
  } finally {
    hostedBrowserDisconnected(main)
    await sockets.dispose()
    main.close()
    core.close()
  }
})
