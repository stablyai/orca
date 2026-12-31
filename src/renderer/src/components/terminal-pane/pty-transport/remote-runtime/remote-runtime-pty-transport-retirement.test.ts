import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { SAVED_RESUME_ORIGIN_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/protocol-version'
import {
  TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY
} from '#shared/terminal/runtime-policy/terminal-runtime-capabilities'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { afterEach, assert, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  installFakeServerPaneHost,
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

it('leaves a sleeping host pane asleep when its mirror is destroyed between polls', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const { transport } = await createPane(host.id, true, 'web-terminal-host-tab-1')
  const { host: serverPane } = installFakeServerPaneHost(bridge, () => callbacks)
  serverPane.slept = true
  const answer = bridge.runtimeCall.getMockImplementation()
  assert.isDefined(answer)
  let listed = false
  bridge.runtimeCall.mockImplementation(async (request) => {
    if (!listed && request.method === 'session.tabs.activate') {
      return { ok: false, error: { code: 'tab_not_found', message: 'tab_not_found' } }
    }
    listed ||= request.method === 'session.tabs.list'
    return answer(request)
  })

  const connecting = transport.connect({ url: '', callbacks: {} })
  await vi.advanceTimersByTimeAsync(200)
  expect(listed).toBe(true)
  transport.destroy?.()
  await vi.advanceTimersByTimeAsync(300)
  await connecting

  expect(serverPane.slept).toBe(true)
})

it('keeps a live split open when separate stale host listings show only its sibling', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const { transport } = await createPane(wsl, true, 'web-terminal-host-tab-1')
  onTestFinished(() => transport.destroy?.())
  const leaf = { type: 'terminal', parentTabId: 'host-tab-1', leafId: 'pane:1' }
  const sibling = { ...leaf, leafId: 'pane:2', status: 'ready', terminal: 'terminal-2' }
  const listings = [
    [sibling],
    [sibling, { ...leaf, status: 'pending-handle' }],
    [sibling],
    [sibling, { ...leaf, status: 'ready', terminal: 'terminal-1' }]
  ]
  const answer = bridge.runtimeCall.getMockImplementation()!
  bridge.runtimeCall.mockImplementation(async (request) => {
    if (request.method === 'session.tabs.list') {
      return { ok: true, result: { tabs: listings.shift() } }
    }
    return request.method === 'session.tabs.activate'
      ? { ok: false, error: { code: 'tab_not_found', message: 'tab_not_found' } }
      : answer(request)
  })
  const onError = vi.fn()
  void transport.connect({ url: '', callbacks: { onError } })
  await vi.advanceTimersByTimeAsync(5_000)

  expect(onError.mock.calls).toEqual([])
  expect(transport.getPtyId()).toBe(toRemoteRuntimePtyId('terminal-1', wsl))
})

it('keeps keys typed in an outage when a late answer had named the terminal this one replaced', async () => {
  const { transport } = await createPane(wsl, true, 'web-terminal-host-tab-1')
  onTestFinished(() => transport.destroy?.())
  const { queueAcceptedWebSessionTerminalSnapshot: publish } =
    await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
  const listed = (terminal: string): RuntimeMobileSessionTabsResult => ({
    worktree: 'wt-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: 'host-tab-1::pane:1',
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: 'host-tab-1::pane:1',
        parentTabId: 'host-tab-1',
        leafId: 'pane:1',
        title: 'Terminal',
        isActive: true,
        status: 'ready',
        terminal,
        incarnationId: `${terminal}-run`
      }
    ]
  })
  let current = 'terminal-1'
  let answerLate: (() => void) | null = null
  let holdsNextActivation = false
  bridge.runtimeCall.mockImplementation(async (request) => {
    const result = listed(current)
    if (request.method === 'session.tabs.activate' && holdsNextActivation) {
      holdsNextActivation = false
      await new Promise<void>((resolve) => (answerLate = resolve))
    }
    return request.method.startsWith('session.tabs.')
      ? { ok: true, result }
      : { ok: true, result: {} }
  })
  const subscribed = async (count: number): Promise<void> => {
    await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(count), 5_000)
    const { streamId } = bridge.latestSubscribePayload()
    callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
    bridge.emitSnapshot(streamId, 'prompt$ ')
    await vi.waitFor(() => expect(transport.getRecoveryState?.().phase).toBe('connected'))
  }
  transport.attach({ existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl), callbacks: {} })
  await subscribed(1)

  holdsNextActivation = true
  callbacks?.onClose?.()
  await vi.waitFor(() => expect(answerLate).not.toBeNull())
  current = 'terminal-2'
  publish(listed(current), wsl)
  await vi.waitFor(() => expect(transport.getPtyId()).toBe(toRemoteRuntimePtyId(current, wsl)))
  answerLate!()
  await new Promise((resolve) => setTimeout(resolve))
  await subscribed(2)

  callbacks?.onClose?.()
  transport.sendInput('typed in the outage', 'driving')
  await subscribed(3)
  const sent = () =>
    bridge.subscriptionSendBinary.mock.calls
      .map(([bytes]) => decodeTerminalStreamFrame(bytes))
      .filter((frame) => frame?.opcode === TerminalStreamOpcode.Input)
      .map((frame) => new TextDecoder().decode(frame!.payload))
  await vi.waitFor(() => expect(sent()).toEqual(['typed in the outage']))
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

it.each([
  { refusal: 'unsent', data: { requestSent: false }, phase: 'disconnected', errors: 0, revived: 1 },
  { refusal: 'possibly sent', data: undefined, phase: 'offline', errors: 1, revived: 0 }
])(
  'repeats a create refused by a manual disconnect only when $refusal, so no second shell starts',
  async ({ data, phase, errors, revived }) => {
    const { reviveRemoteRuntimePtyRecoveriesForEnvironment: revive } =
      await import('./recovery/remote-runtime-pty-control-ready-revivers')
    const { transport } = await createPane(host.id)
    onTestFinished(() => transport.destroy?.())
    const sent: unknown[] = []
    let refused = true
    bridge.runtimeCall.mockImplementation(async ({ method, params }) => {
      if (method === 'terminal.create') {
        sent.push(params.clientMutationId)
      }
      return refused || method !== 'terminal.create'
        ? { ok: false, error: { code: 'runtime_manually_disconnected', message: 'off', data } }
        : { ok: true, result: { terminal: { handle: 'terminal-1' } } }
    })
    const onError = vi.fn()
    await transport.connect({ url: '', callbacks: { onError } })
    expect(transport.getRecoveryState?.().phase).toBe(phase)
    expect(onError).toHaveBeenCalledTimes(errors)
    expect(sent).toHaveLength(1)

    refused = false
    expect(revive(host.id)).toBe(revived)
    await vi.waitFor(() => expect(sent).toHaveLength(1 + revived))
    expect(new Set(sent).size).toBe(1)
  }
)

it('resumes a saved agent through the host after a refusal, so no second agent joins its session', async () => {
  const { reviveRemoteRuntimePtyRecoveriesForEnvironment: revive } =
    await import('./recovery/remote-runtime-pty-control-ready-revivers')
  const { transport } = await createPane(host.id)
  onTestFinished(() => transport.destroy?.())
  const launches: unknown[] = []
  let refused = true
  bridge.runtimeCall.mockImplementation(async ({ method, params }) => {
    if (refused) {
      const data = { requestSent: false }
      return { ok: false, error: { code: 'runtime_manually_disconnected', message: 'off', data } }
    }
    if (method === 'status.get') {
      const capabilities = [
        AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY,
        TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY,
        SAVED_RESUME_ORIGIN_RUNTIME_CAPABILITY
      ]
      return { ok: true, result: { capabilities } }
    }
    if (method === 'terminal.create' || method === 'terminal.ensureAgentSession') {
      const { resumeOrigin, spawnIntent } = params
      launches.push({ method, resumeOrigin, spawnIntent })
    }
    return { ok: true, result: { terminal: { handle: 'terminal-1' } } }
  })
  await transport.connect({
    url: '',
    command: 'claude --resume abc',
    launchAgent: 'claude',
    resumeProviderSession: { key: 'session_id', id: 'abc' },
    resumeOrigin: 'saved',
    resumeSpawnIntent: 'automatic-restore',
    callbacks: {}
  })
  expect(transport.getRecoveryState?.().phase).toBe('disconnected')

  refused = false
  expect(revive(host.id)).toBe(1)
  await vi.waitFor(() => expect(transport.getPtyId()).not.toBeNull())
  expect(launches).toEqual([
    {
      method: 'terminal.ensureAgentSession',
      resumeOrigin: 'saved',
      spawnIntent: 'automatic-restore'
    }
  ])
})

it('resumes a custom Claude agent with its own command, and repeats that request after a lost answer', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const { transport } = await createPane(host.id)
  onTestFinished(() => transport.destroy?.())
  const launches: { method: string; params: Record<string, unknown> }[] = []
  bridge.runtimeCall.mockImplementation(async ({ method, params }) => {
    if (method === 'status.get') {
      const capabilities = [
        AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY,
        TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY
      ]
      return { ok: true, result: { capabilities } }
    }
    if (method === 'terminal.create' || method === 'terminal.ensureAgentSession') {
      launches.push({ method, params })
      if (launches.length === 1) {
        return { ok: false, error: { code: 'runtime_unavailable', message: 'lost' } }
      }
    }
    return { ok: true, result: { terminal: { handle: 'terminal-1' } } }
  })
  const env = { ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work', CLAUDE_CONFIG_DIR: '/srv/.claude-work' }
  const launchConfig = { agentCommand: 'claude-work', agentArgs: '', agentEnv: env }
  const connected = transport.connect({
    url: '',
    command: 'claude-work --resume abc',
    env,
    launchConfig,
    launchAgent: 'claude',
    resumeProviderSession: { key: 'session_id', id: 'abc' },
    resumeOrigin: 'saved',
    callbacks: {}
  })
  await vi.advanceTimersByTimeAsync(1_000)
  await connected

  expect(launches.map(({ method }) => method)).toEqual(['terminal.create', 'terminal.create'])
  expect(launches[0]?.params).toMatchObject({
    command: 'claude-work --resume abc',
    env,
    launchConfig,
    resumeProviderSession: { key: 'session_id', id: 'abc' }
  })
  expect(launches[1]?.params).toEqual({ ...launches[0]?.params, reconcileExisting: true })
})

it('never adopts a host retired between hydration and the first connect', async () => {
  const { transport, publish, replaceParent } = await createPane(wsl, false)
  publish([host])
  replaceParent()
  await transport.connect({ url: '', callbacks: {} })
  expect(transport.getRecoveryState?.().phase).toBe('disposed')
  expect(bridge.runtimeCall.mock.calls).toEqual([])
})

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
