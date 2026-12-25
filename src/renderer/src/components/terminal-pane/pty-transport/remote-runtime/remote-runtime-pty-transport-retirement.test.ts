import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  TerminalStreamOpcode
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  readyHostSessionInventoryResponse
} from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ tabsByWorktree: {} }) } }))

const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
let callbacks: MultiplexSubscriptionCallbacks = null
const bridge = createRemoteRuntimeTransportMocks({
  getCallbacks: () => callbacks,
  setCallbacks: (next) => {
    callbacks = next
  },
  getResolvedPaneHandle: () => 'terminal-1',
  setResolvedPaneHandle: () => {}
})

beforeEach(bridge.resetRemoteRuntimeTransport)
afterEach(() => vi.unstubAllGlobals())

async function createPane(
  environmentId = wsl,
  hydrated = true,
  tabId = 'tab-1',
  trustWorktreeId?: string
) {
  const { replaceRuntimeEnvironmentRevisions: publish, runtimeEnvironmentLifetime } =
    await import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  publish(hydrated ? [host] : [])
  const transport = createRemoteRuntimePtyTransport(environmentId, {
    worktreeId: 'wt-1',
    tabId,
    leafId: 'pane:1',
    trustWorktreeId
  })
  const replaceParent = () => publish([host], { retired: [host.id], sameHost: [] })
  return {
    transport,
    replaceParent,
    publish,
    retirement: runtimeEnvironmentLifetime(host.id).signal
  }
}

it('retires the handle and all one-shot writes when a WSL parent reuses its revision', async () => {
  const { transport, replaceParent } = await createPane()
  onTestFinished(() => transport.destroy?.())
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  bridge.runtimeCall.mockClear()

  replaceParent()
  const sent = transport.sendInputImmediate('private')
  const resized = transport.resize(100, 30, { claim: true })
  const accepted = await transport.sendInputAccepted?.('private', 'driving')
  expect(bridge.runtimeCall.mock.calls).toEqual([])
  expect([sent, resized, accepted]).toEqual([false, false, false])
  expect(transport.getPtyId()).toBeNull()
})

it('lets only the user, not its own reattach, wake an idle-stopped host', async () => {
  const { transport } = await createPane(wsl, true, 'web-terminal-host-tab-1')
  onTestFinished(() => transport.destroy?.())
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  // Reconnect pressed as the pane recovered by itself: it starts nothing, so it asks for nothing later.
  expect(transport.retryRecovery?.(true)).toBe(false)

  const wakes: boolean[] = []
  bridge.runtimeCall.mockImplementation(async ({ background }) => {
    wakes.push(background !== true)
    return { ok: false, error: { code: 'remote_runtime_unavailable', message: 'asleep' } }
  })
  callbacks?.onClose?.()
  await vi.waitFor(() => expect(wakes).not.toEqual([]))
  expect(wakes).not.toContain(true)

  transport.wakeForUse?.(true)
  transport.retryRecovery?.(true)
  await vi.waitFor(() =>
    expect(bridge.runtimeCall).toHaveBeenCalledWith(
      expect.objectContaining({ wake: true, personAsked: true })
    )
  )
})

it.each([
  ['web-terminal-host-tab-1', 'connect'],
  ['tab-1', 'connect'],
  ['web-terminal-host-tab-1', 'attach'],
  ['tab-1', 'attach'],
  // Asks what the host supports before it creates, through a probe that isn't marked automatic.
  ['tab-1', 'connect', 'wt-1']
] as const)(
  'lets a failed first open (%s, %s, %s) wake an idle-stopped host only when the user asks again',
  async (tabId, entry, trustWorktreeId?: string) => {
    const { transport } = await createPane(wsl, true, tabId, trustWorktreeId)
    onTestFinished(() => transport.destroy?.())
    const wakes: boolean[] = []
    bridge.runtimeCall.mockImplementation(async ({ background }) => {
      wakes.push(background !== true)
      return { ok: false, error: { code: 'remote_runtime_unavailable', message: 'asleep' } }
    })
    if (entry === 'attach') {
      transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
    } else {
      void transport.connect({ url: '', callbacks: {} })
    }
    await vi.waitFor(() => expect(wakes.filter((wake) => !wake).length).toBeGreaterThan(1), 5_000)
    expect(wakes[0]).toBe(true)
    expect(wakes.lastIndexOf(true)).toBeLessThan(wakes.indexOf(false))

    transport.wakeForUse?.(true)
    transport.retryRecovery?.(true)
    await vi.waitFor(
      () =>
        expect(bridge.runtimeCall).toHaveBeenCalledWith(
          expect.objectContaining({ wake: true, personAsked: true })
        ),
      5_000
    )
  }
)

it.each(['terminal.create', 'status.get'])(
  'spends one Reconnect on one %s, so its later retries never wake the host',
  async (retried) => {
    const { transport } = await createPane(wsl)
    onTestFinished(() => transport.destroy?.())
    const calls: string[] = []
    // A timeout, not a refusal: the host may still be starting, so the retries go on.
    bridge.runtimeCall.mockImplementation(async ({ method, wake, background }) => {
      if (method === 'status.get' && retried !== method) {
        return { ok: true, result: { capabilities: ['terminal.create-idempotency.v2'] } }
      }
      if (method === retried) {
        calls.push(wake ? 'wake' : background ? 'background' : 'first open')
      }
      return { ok: false, error: { code: 'runtime_timeout', message: 'timed out' } }
    })
    void transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(calls).toContain('background'), 5_000)
    calls.length = 0

    transport.retryRecovery?.(true)
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(1), 5_000)
    expect(calls).toEqual(['wake', 'background'])
  }
)

it('still lets a newer open wake the host after the create it replaced fails', async () => {
  const { transport } = await createPane(wsl)
  onTestFinished(() => transport.destroy?.())
  const answers: Record<string, PromiseWithResolvers<unknown>> = {
    'terminal.create': Promise.withResolvers(),
    'terminal.resolvePane': Promise.withResolvers()
  }
  const calls: [string, boolean][] = []
  bridge.runtimeCall.mockImplementation(async ({ method, background }) => {
    calls.push([method, background !== true])
    return answers[method]?.promise
  })
  const fail = (code: string) => ({ ok: false, error: { code, message: code } })
  const replaced = transport.connect({ url: '', callbacks: {} })
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  void transport.connect({ url: '', sessionId: 'pty-on-host', callbacks: {} })
  await vi.waitFor(() => expect(calls).toHaveLength(2))
  answers['terminal.create']!.resolve(fail('remote_runtime_unavailable'))
  await replaced
  answers['terminal.create'] = Promise.withResolvers()
  answers['terminal.resolvePane']!.resolve(fail('terminal_not_found'))
  await vi.waitFor(() => expect(calls.length).toBeGreaterThan(2))
  expect(calls.slice(2).filter(([, wakes]) => !wakes)).toEqual([])
})

it.each([
  ['', 0],
  [' after a failed exit check', 1]
])('ends a pane whose terminal exited on a shared channel%s', async (_when, failures) => {
  let failuresLeft = failures
  const { transport } = await createPane(wsl, true, 'web-terminal-host-tab-1')
  onTestFinished(() => transport.destroy?.())
  const answer = bridge.runtimeCall.getMockImplementation()!
  const exited = { handle: 'terminal-1', connected: false, verdict: 'exited' }
  bridge.runtimeCall.mockImplementation(async (request) => {
    if (request.method === 'session.tabs.list') {
      return readyHostSessionInventoryResponse('terminal-1')
    }
    if (request.method === 'terminal.show' && failuresLeft-- > 0) {
      return { ok: false, error: { code: 'remote_runtime_unavailable', message: 'lost' } }
    }
    return request.method === 'terminal.show'
      ? { ok: true, result: { terminal: exited } }
      : answer(request)
  })
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))

  callbacks?.onResponse({
    ok: true,
    result: { type: 'end', streamId, verdict: 'exited', closedChannel: true }
  })
  await vi.waitFor(() => expect(transport.getPtyId()).toBeNull())
  expect(bridge.subscribeFrameCount()).toBe(1)
})

it('marks an exit check it repeats after the pane is live again as its own', async () => {
  const { transport } = await createPane(wsl, true, 'web-terminal-host-tab-1')
  onTestFinished(() => transport.destroy?.())
  const answer = bridge.runtimeCall.getMockImplementation()!
  const checksWhileLive: unknown[] = []
  bridge.runtimeCall.mockImplementation(async (request) => {
    if (request.method === 'session.tabs.list') {
      return readyHostSessionInventoryResponse('terminal-1')
    }
    if (request.method !== 'terminal.show') {
      return answer(request)
    }
    if (transport.isConnected()) {
      checksWhileLive.push(request)
    }
    return { ok: false, error: { code: 'remote_runtime_unavailable', message: 'lost' } }
  })
  const subscribed = async (count: number): Promise<number> => {
    await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(count), 5_000)
    const { streamId } = bridge.latestSubscribePayload()
    callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
    bridge.emitSnapshot(streamId, 'prompt$ ')
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    return streamId
  }
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  const streamId = await subscribed(1)
  callbacks?.onResponse({
    ok: true,
    result: { type: 'error', streamId, message: 'no_connected_pty' }
  })
  await subscribed(2)

  await vi.waitFor(() => expect(checksWhileLive).not.toEqual([]), 5_000)
  expect(checksWhileLive[0]).toMatchObject({ background: true })
})

it.each([
  ['destroyed', 7],
  ['destroyed then rotated', 8],
  ['destroyed then replaced', null],
  ['replaced', null]
] as const)(
  'cleans up a late create only on the original WSL parent (%s)',
  async (state, closeAt) => {
    const { transport, replaceParent, publish } = await createPane()
    const create = Promise.withResolvers<unknown>()
    const calls: [string, number][] = []
    bridge.runtimeCall.mockImplementation(
      async ({ method, expectedEnvironmentPairingRevision }) => {
        calls.push([method, expectedEnvironmentPairingRevision])
        return method === 'terminal.create' ? create.promise : { ok: true, result: {} }
      }
    )
    const connecting = transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(calls).toEqual([['terminal.create', 7]]))
    if (state !== 'replaced') {
      transport.destroy?.()
    }
    if (state === 'destroyed then rotated') {
      publish([{ ...host, pairingRevision: 8 }], {
        retired: [],
        sameHost: [{ id: host.id, fromRevision: 7, toRevision: 8 }]
      })
    } else if (state !== 'destroyed') {
      replaceParent()
    }
    create.resolve({ ok: true, result: { terminal: { handle: 'old-handle' } } })
    await connecting
    expect(calls).toEqual([
      ['terminal.create', 7],
      ...(closeAt === null ? [] : [['terminal.close', closeAt]])
    ])
    expect(transport.getPtyId()).toBeNull()
    expect(transport.getRecoveryState?.().phase).toBe('disposed')
  }
)

it.each([host.id, wsl])('binds a pane restored before the first catalog to %s', async (id) => {
  const { transport, publish } = await createPane(id, false)
  onTestFinished(() => transport.destroy?.())
  publish([host])
  const connecting = transport.connect({ url: '', callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
  expect(await connecting).toMatchObject({ id: toRemoteRuntimePtyId('terminal-1', id) })
  expect(bridge.runtimeCall.mock.calls[0]?.[0]).toMatchObject({
    selector: id,
    method: 'terminal.create',
    expectedEnvironmentPairingRevision: 7
  })
})

it('never adopts a host retired between hydration and the first connect', async () => {
  const { transport, publish, replaceParent } = await createPane(wsl, false)
  publish([host])
  replaceParent()
  await transport.connect({ url: '', callbacks: {} })
  expect(transport.getRecoveryState?.().phase).toBe('disposed')
  expect(bridge.runtimeCall.mock.calls).toEqual([])
})

it.each(['detach', 'destroy', 'pending destroy'])(
  'leaves no retirement callback on an unused legacy relay transport after %s',
  async (teardown) => {
    const { transport, replaceParent, retirement } = await createPane()
    const { createLegacyRelayBridgeTransport } =
      await import('../legacy-relay/legacy-relay-bridge-transport')
    const listen = () => () => {}
    Object.assign(window.api, {
      legacyRelayBridge: {
        listPanes: async () => [],
        onPanes: listen,
        onReplay: listen,
        onData: listen,
        onExit: listen,
        attach: async () => ({ status: 'attached', acquisitionId: 1, replay: '' }),
        detach: () => {},
        close: async () => {}
      }
    })
    const wrapper = createLegacyRelayBridgeTransport('ssh-pty', transport)
    if (teardown !== 'pending destroy') {
      await wrapper.connect({ url: '', sessionId: 'ssh-pty', callbacks: {} })
      expect(wrapper.isConnected()).toBe(true)
    }
    if (teardown === 'detach') {
      wrapper.detach?.()
    } else {
      wrapper.destroy?.()
    }
    expect(getEventListeners(retirement, 'abort')).toHaveLength(0)
    const before = transport.getRecoveryState?.().phase
    replaceParent()
    expect(transport.getRecoveryState?.().phase).toBe(before)
  }
)

async function openPanesOnOlderHost(count: number) {
  const panes = await Promise.all(
    Array.from({ length: count }, (_, index) => createPane(wsl, true, `tab-${index}`))
  )
  const transports = panes.map(({ transport }) => transport)
  onTestFinished(() => transports.forEach((transport) => transport.destroy?.()))
  const { getRemoteRuntimeTerminalMultiplexer } =
    await import('@/runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry')
  const release = getRemoteRuntimeTerminalMultiplexer(wsl).prewarm()
  callbacks?.onResponse({ ok: true, result: { type: 'end', streamId: 1, closedChannel: true } })
  callbacks?.onClose?.()
  release()
  type Channel = { terminals: string[]; closed: boolean; end: () => void }
  const channels: Channel[] = []
  bridge.runtimeSubscribe.mockImplementation(async (_, cb) => {
    const channel: Channel = {
      terminals: [],
      closed: false,
      end: () => {
        cb.onResponse({ ok: true, result: { type: 'end', streamId: 1, closedChannel: true } })
        cb.onClose()
      }
    }
    channels.push(channel)
    cb.onResponse({ ok: true, result: { type: 'ready' } })
    return {
      unsubscribe: () => {
        channel.closed = true
      },
      sendBinary(bytes: Uint8Array<ArrayBufferLike>) {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.opcode === TerminalStreamOpcode.Subscribe) {
          const request = decodeTerminalStreamJson<{ terminal: string }>(frame.payload)!
          channel.terminals.push(request.terminal)
        }
      }
    }
  })
  return { transports, channels }
}

it('gives each concurrent create only its own prewarmed channel on an older host', async () => {
  const { transports, channels } = await openPanesOnOlderHost(3)
  let created = 0
  bridge.runtimeCall.mockImplementation(async ({ method }) =>
    method === 'terminal.create'
      ? { ok: true, result: { terminal: { handle: `terminal-${++created}` } } }
      : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'lost' } }
  )
  await Promise.all(transports.map((pane) => pane.connect({ url: '', callbacks: {} })))
  expect(channels.map(({ terminals }) => terminals)).toEqual([
    ['terminal-1'],
    ['terminal-2'],
    ['terminal-3']
  ])

  channels[0]!.end()
  expect(channels.slice(1, 3).map(({ closed }) => closed)).toEqual([false, false])
  expect(transports.slice(1).map((pane) => pane.getPtyId())).toEqual([
    toRemoteRuntimePtyId('terminal-2', wsl),
    toRemoteRuntimePtyId('terminal-3', wsl)
  ])
})

it('attaches a restored host session on its prewarmed channel', async () => {
  const { transports, channels } = await openPanesOnOlderHost(1)
  await transports[0]!.connect({ url: '', sessionId: 'host-native-pty', callbacks: {} })
  expect(channels.map(({ terminals }) => terminals)).toEqual([['terminal-1']])
})

it.each(['fails', 'is cancelled'])(
  'closes the prewarmed channel when its create %s',
  async (outcome) => {
    const { transports, channels } = await openPanesOnOlderHost(1)
    const create = Promise.withResolvers<unknown>()
    bridge.runtimeCall.mockImplementation(async ({ method }) =>
      method === 'terminal.create' ? create.promise : { ok: true, result: {} }
    )
    const connecting = transports[0]!.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(channels).toHaveLength(1))
    if (outcome === 'fails') {
      create.resolve({ ok: false, error: { code: 'invalid_argument', message: 'no shell' } })
    } else {
      transports[0]!.destroy?.()
      create.resolve({ ok: true, result: { terminal: { handle: 'terminal-1' } } })
    }
    await connecting
    expect(channels).toMatchObject([{ terminals: [], closed: true }])
  }
)
