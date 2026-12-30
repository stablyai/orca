import { AgentBrowserCaptureCommands } from '../browser/agent-browser/commands/agent-browser-capture-commands'
import {
  mockBrowserManager,
  mockWebContents
} from '../browser/agent-browser/testing/agent-browser-bridge-test-harness'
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
  runWithBrowserRpcCall,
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
  const main = new BackendPortRpc(
    wrap(port1),
    'main',
    (_method, params, signal, connection) =>
      handleBrowserCommand(params, signal, connection, async () => commands),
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

it('stops a still-running script on disconnect even after the caller left', async () => {
  const connection = new AbortController()
  const caller = new AbortController()
  const script = Promise.withResolvers<void>()
  const guest = mockWebContents(100)
  guest.debugger.sendCommand.mockImplementation(async (method) => {
    if (method === 'Runtime.terminateExecution') {
      script.resolve()
    }
    return script.promise
  })
  const target = { browserPageId: 'tab-1', webContentsId: guest.id }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the page lookup and queue are needed for cancellation.
  const commands = new AgentBrowserCaptureCommands({
    enqueueTargetedCommand: (
      _: unknown,
      __: unknown,
      run: (name: string, page: typeof target) => Promise<unknown>
    ) => run('page', target),
    requireTargetWebContents: () => guest,
    getWebContents: () => guest
  } as unknown as ConstructorParameters<typeof AgentBrowserCaptureCommands>[0])
  const result = runWithBrowserRpcCall(undefined, connection.signal, () =>
    commands.evaluate('while(true){}', undefined, undefined, caller.signal)
  )
  caller.abort()
  await expect(result).rejects.toThrow()
  connection.abort()
  await script.promise
})
