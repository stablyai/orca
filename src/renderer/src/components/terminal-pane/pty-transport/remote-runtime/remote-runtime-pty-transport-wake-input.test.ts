import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  installFakeServerPaneHost
} from '../remote/remote-runtime-pty-transport-test-harness'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
  subscribeFrameCount,
  resetRemoteRuntimeTransport
} = createRemoteRuntimeTransportMocks({
  getCallbacks: () => subscriptionCallbacks,
  setCallbacks: (callbacks) => {
    subscriptionCallbacks = callbacks
  },
  getResolvedPaneHandle: () => resolvedPaneHandle,
  setResolvedPaneHandle: (handle) => {
    resolvedPaneHandle = handle
  }
})

function sentText(): string {
  return subscriptionSendBinary.mock.calls
    .map(([bytes]) => decodeTerminalStreamFrame(bytes))
    .filter((frame) => frame?.opcode === TerminalStreamOpcode.Input)
    .map((frame) => decodeTerminalStreamText(frame!.payload))
    .join('')
}

type PaneOptions = { keepTypeAheadThroughWake?: () => boolean }

async function createServerPaneTransport(options: PaneOptions = {}) {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true,
    ...options
  })
  onTestFinished(() => transport.destroy?.())
  return transport
}

/** Completes the latest subscribe as a real host does: `subscribed`, then the snapshot. */
async function completeSubscribe(count: number): Promise<void> {
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(count))
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
}

/** Records each activation's intent; while `gate` is set, activations wait on it. */
function recordActivations() {
  const intents: string[] = []
  const state: { gate: Promise<void> | null } = { gate: null }
  const answer = runtimeCall.getMockImplementation()!
  runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
    if (request.method === 'session.tabs.activate') {
      const params: unknown = request.params
      intents.push(
        params && typeof params === 'object' && 'intent' in params ? String(params.intent) : ''
      )
      if (state.gate) {
        await state.gate
      }
    }
    return answer(request)
  })
  return { intents, state }
}

/** Opens a server pane that names `terminal-1` while the host hands it `terminal-2`, typing before it binds. */
async function openPaneTypingBeforeBind() {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true
  })
  onTestFinished(() => transport.destroy?.())
  resolvedPaneHandle = 'terminal-2'
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: {}
  })
  transport.sendInput('echo typed\r', 'driving')
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId: latestSubscribePayload().streamId, capabilities: {} }
  })
  emitSnapshot(latestSubscribePayload().streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  return transport
}

describe('keys typed while a server pane opens onto a different terminal', () => {
  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
  })

  it('drops them when the old terminal was not slept, as after a restart by another client', async () => {
    const transport = await openPaneTypingBeforeBind()
    // Settled: the hold let go of what it had, so nothing more can be sent from it.
    await vi.waitFor(() => expect(transport.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).not.toContain('echo typed')
    // The pane now shows terminal-2: what is typed at it reaches it.
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
  })

  it('delivers them once, before later keys, when the host slept the old terminal during the open', async () => {
    const { state } = recordActivations()
    let release = (): void => {}
    state.gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const transport = await createServerPaneTransport()
    resolvedPaneHandle = 'terminal-2'
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    transport.sendInput('echo typed\r', 'driving')
    // Another client sleeps the pane's terminal before its first open answers.
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    state.gate = null
    release()
    await completeSubscribe(1)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo typed\recho after\r'))
  })

  it('drops them once the slept terminal was seen live again under the same handle', async () => {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    // An agent pane wakes into the handle it slept with, and the host serves it live.
    const woken = await createServerPaneTransport()
    woken.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(woken.isConnected()).toBe(true))
    woken.destroy?.()
    subscriptionSendBinary.mockClear()
    // Later another client restarts it, while a remounted pane holds keys typed at the old screen.
    resolvedPaneHandle = 'terminal-2'
    const remounted = await createServerPaneTransport()
    remounted.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    remounted.sendInput('echo typed\r', 'driving')
    await completeSubscribe(1)
    await vi.waitFor(() => expect(remounted.isConnected()).toBe(true))
    await vi.waitFor(() => expect(remounted.hasUndeliveredInput?.()).toBe(false))
    remounted.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after\r'))
  })

  it('delivers keys typed while a slept pane with no named terminal wakes (switch on)', async () => {
    const transport = await createServerPaneTransport({ keepTypeAheadThroughWake: () => true })
    resolvedPaneHandle = 'terminal-2'
    const connected = transport.connect({ url: '', cols: 80, rows: 24, callbacks: {} })
    transport.sendInput('echo typed\r', 'driving')
    await completeSubscribe(1)
    await connected
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo typed\recho after\r'))
  })
})

describe("a server pane's wake", () => {
  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
  })

  async function commitHostSleep(handle = 'terminal-1'): Promise<void> {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: [handle]
    })
  }

  async function connectedPane() {
    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    return transport
  }

  it('ends with the terminal a published handle binds, so the next sleep is not woken', async () => {
    const transport = await connectedPane()
    await commitHostSleep('terminal-1')
    const { intents, state } = recordActivations()
    let release = (): void => {}
    state.gate = new Promise<void>((resolve) => {
      release = resolve
    })
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(intents).toEqual(['automatic']))
    transport.sendInput('x', 'driving')
    // The host publishes the woken terminal before the in-flight inventory answers.
    const { queueAcceptedWebSessionTerminalSnapshot } =
      await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
    const published: RuntimeMobileSessionTabsResult = {
      worktree: 'wt-1',
      publicationEpoch: 'epoch-woken',
      snapshotVersion: 3,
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
          terminal: 'terminal-2'
        }
      ]
    }
    queueAcceptedWebSessionTerminalSnapshot(published, 'env-1')
    await completeSubscribe(2)
    state.gate = null
    release()
    await vi.waitFor(() => expect(transport.getRecoveryState?.().phase).toBe('connected'))

    intents.length = 0
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(intents.length).toBeGreaterThan(0))
    expect(intents[0]).toBe('automatic')
  })

  it('asks for one retry per wake, not one per key', async () => {
    const transport = await connectedPane()
    await commitHostSleep('terminal-1')
    const { state } = recordActivations()
    state.gate = new Promise<void>(() => {})
    const { RemoteRuntimePtyRecoveryState } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const retryNow = vi.spyOn(RemoteRuntimePtyRecoveryState.prototype, 'retryNow')
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(transport.getRecoveryState?.().phase).not.toBe('connected'))
    for (const key of 'echo hi') {
      transport.sendInput(key, 'driving')
    }
    expect(retryNow).toHaveBeenCalledTimes(1)
  })

  it('asks the next reconnect as automatic once the key-started attempt fails', async () => {
    const transport = await connectedPane()
    await commitHostSleep('terminal-1')
    const intents: string[] = []
    const answer = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        const params: unknown = request.params
        intents.push(
          params && typeof params === 'object' && 'intent' in params ? String(params.intent) : ''
        )
      }
      if (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list') {
        throw new Error('runtime_unavailable')
      }
      return answer(request)
    })
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const untilBackoff = async (): Promise<void> => {
      while (transport.getRecoveryState?.().phase !== 'backoff') {
        await vi.advanceTimersByTimeAsync(50)
      }
    }
    subscriptionCallbacks?.onClose?.()
    await untilBackoff()
    expect(intents).toEqual(['automatic'])
    transport.sendInput('x', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(intents).toEqual(['automatic', 'user'])
    await untilBackoff()
    await vi.waitFor(() => expect(intents.length).toBe(3))
    expect(intents[2]).toBe('automatic')
  })
})

describe('a server pane against a host that sleeps it', () => {
  let fake: ReturnType<typeof installFakeServerPaneHost>
  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
    fake = installFakeServerPaneHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
  })

  async function advanceUntil(done: () => boolean, maxMs = 60_000): Promise<boolean> {
    for (let elapsed = 0; elapsed < maxMs && !done(); elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50)
    }
    return done()
  }

  const showsTerminal = (
    transport: Awaited<ReturnType<typeof createServerPaneTransport>>,
    terminal: string
  ): boolean =>
    transport.isConnected() &&
    transport.getRecoveryState?.().phase === 'connected' &&
    !fake.host.slept &&
    fake.host.handle === terminal &&
    [...fake.host.streams.values()].includes(terminal)

  function type(transport: { sendInput: (data: string, kind: 'driving') => void }, text: string) {
    for (const key of text) {
      transport.sendInput(key, 'driving')
    }
  }

  async function openPane(terminal = 'terminal-1') {
    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId(terminal, 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    return transport
  }

  /** A pane still mounted when its host slept the terminal, once automatic recovery has asked. */
  async function mountedPaneWhoseTerminalSlept() {
    const transport = await openPane()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-1'))).toBe(true)
    await fake.sleep()
    expect(await advanceUntil(() => fake.host.intents.includes('automatic'))).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    return transport
  }

  it('stays asleep while nobody uses it: recovery only ever asks as automatic', async () => {
    await mountedPaneWhoseTerminalSlept()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fake.host.slept).toBe(true)
    expect(fake.host.intents.slice(1).every((intent) => intent === 'automatic')).toBe(true)
  })

  it('wakes on a key, and keys typed before and during the wake reach the woken terminal once, in order', async () => {
    const transport = await mountedPaneWhoseTerminalSlept()
    // The open asked as `user` too: only an activation after the sleep is the wake.
    const askedSinceSleep = fake.host.intents.length
    const release = fake.gateUserActivations()
    type(transport, 'echo A\r')
    expect(
      await advanceUntil(() => fake.host.intents.slice(askedSinceSleep).includes('user'))
    ).toBe(true)
    type(transport, 'echo B\r')
    // The wake is held at the host: B was typed while the terminal still slept.
    expect(fake.host.slept).toBe(true)
    release()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    type(transport, 'echo C\r')
    await advanceUntil(() => fake.received('terminal-2').length >= 21, 5_000)
    expect(fake.received('terminal-2')).toBe('echo A\recho B\recho C\r')
    expect(fake.received('terminal-1')).toBe('')
  })

  it('wakes when shown, and then takes keys', async () => {
    const transport = await mountedPaneWhoseTerminalSlept()
    transport.wakeForUse?.()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    type(transport, 'echo shown\r')
    await advanceUntil(() => fake.received('terminal-2').length >= 11, 5_000)
    expect(fake.received('terminal-2')).toBe('echo shown\r')
  })

  it('reopened while slept: keys typed during the wake reach the woken terminal once, in order', async () => {
    fake.host.slept = true
    await fake.announceSleep('terminal-1')
    const release = fake.gateUserActivations()
    const transport = await openPane()
    type(transport, 'echo A\r')
    expect(await advanceUntil(() => fake.host.intents.includes('user'))).toBe(true)
    type(transport, 'echo B\r')
    expect(fake.host.slept).toBe(true)
    release()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    type(transport, 'echo C\r')
    await advanceUntil(() => fake.received('terminal-2').length >= 21, 5_000)
    expect(fake.received('terminal-2')).toBe('echo A\recho B\recho C\r')
  })

  it('drops keys typed at the old screen when another client restarted the terminal (#10065)', async () => {
    const transport = await openPane()
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-1'))).toBe(true)
    fake.restartElsewhere()
    type(transport, 'echo A\r')
    expect(await advanceUntil(() => showsTerminal(transport, 'terminal-2'))).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    type(transport, 'echo B\r')
    await advanceUntil(() => fake.received('terminal-2').length >= 7, 5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fake.received('terminal-2')).toBe('echo B\r')
  })
})

describe('typing during remote recovery backoff (STA-22535)', () => {
  const UNAVAILABLE_RPC = {
    ok: false,
    error: {
      code: 'remote_runtime_unavailable',
      message: 'Remote Orca runtime is not connected.'
    }
  }

  beforeEach(async () => {
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
    resolvedPaneHandle = 'terminal-1'
    vi.restoreAllMocks()
  })

  function emitStreamError(message: string): void {
    const streamId = latestSubscribePayload().streamId
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: { type: 'error', streamId, message }
    })
  }

  async function connectedPaneWithFakeTimers() {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await vi.advanceTimersByTimeAsync(50)
    await completeSubscribe(1)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    return transport
  }

  it('honors backoff while typing against a down host without sleep proof', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { RemoteRuntimePtyRecoveryState } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const retryNow = vi.spyOn(RemoteRuntimePtyRecoveryState.prototype, 'retryNow')

    let activateCalls = 0
    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate' || request.method === 'terminal.resolvePane') {
        if (request.method === 'session.tabs.activate') {
          activateCalls += 1
        }
        return UNAVAILABLE_RPC
      }
      return baseImpl(request)
    })

    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(transport.getRecoveryState?.().phase).toBe('backoff')
    const baseline = activateCalls

    for (let i = 0; i < 20; i++) {
      if (i % 2 === 0) {
        transport.sendInput('a', 'driving')
      } else {
        void transport.sendInputAccepted?.('b', 'driving')
      }
      await vi.advanceTimersByTimeAsync(200)
    }

    expect(retryNow).not.toHaveBeenCalled()
    expect(activateCalls - baseline).toBe(4)
  })

  it('honors runtime_rpc_queue_overloaded backoff while typing', async () => {
    const transport = await connectedPaneWithFakeTimers()
    const { RemoteRuntimePtyRecoveryState } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const retryNow = vi.spyOn(RemoteRuntimePtyRecoveryState.prototype, 'retryNow')

    let activateCalls = 0
    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        activateCalls += 1
      }
      return baseImpl(request)
    })

    const subBefore = subscribeFrameCount()
    emitStreamError('remote runtime call queue is full')
    await vi.advanceTimersByTimeAsync(10)
    expect(transport.getRecoveryState?.().phase).toBe('backoff')

    let seenSubs = 0
    for (let i = 0; i < 20; i++) {
      transport.sendInput('k', 'driving')
      await vi.advanceTimersByTimeAsync(20)
      while (subscribeFrameCount() - subBefore > seenSubs) {
        seenSubs = subscribeFrameCount() - subBefore
        emitStreamError('remote runtime call queue is full')
        await vi.advanceTimersByTimeAsync(10)
      }
      await vi.advanceTimersByTimeAsync(170)
    }

    expect(retryNow).not.toHaveBeenCalled()
    expect(activateCalls).toBe(3)
  })

  it('does not re-arm a post-deadline disconnected pane on keystrokes', async () => {
    const transport = await connectedPaneWithFakeTimers()
    let activateCalls = 0
    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        activateCalls += 1
        return UNAVAILABLE_RPC
      }
      if (request.method === 'session.tabs.list') {
        return UNAVAILABLE_RPC
      }
      return baseImpl(request)
    })

    subscriptionCallbacks?.onClose?.()
    await vi.advanceTimersByTimeAsync(200_000)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    const beforeTyping = activateCalls

    for (const key of 'abcde') {
      transport.sendInput(key, 'driving')
      await vi.advanceTimersByTimeAsync(200)
    }

    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    expect(activateCalls).toBe(beforeTyping)
  })

  it('spends at most one wake retry per outage even with host sleep proof, resetting on retryRecovery', async () => {
    const transport = await connectedPaneWithFakeTimers()
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    const { RemoteRuntimePtyRecoveryState } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const retryNow = vi.spyOn(RemoteRuntimePtyRecoveryState.prototype, 'retryNow')

    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list') {
        return UNAVAILABLE_RPC
      }
      return baseImpl(request)
    })

    const untilBackoff = async (): Promise<void> => {
      for (let elapsed = 0; elapsed < 20_000; elapsed += 50) {
        if (transport.getRecoveryState?.().phase === 'backoff') {
          return
        }
        await vi.advanceTimersByTimeAsync(50)
      }
    }

    emitStreamError('remote runtime call queue is full')
    await vi.advanceTimersByTimeAsync(10)
    expect(transport.getRecoveryState?.().phase).toBe('backoff')

    // First key spends the single outage-scoped wake retry; later keys across backoff and disconnected do not.
    transport.sendInput('a', 'driving')
    await vi.advanceTimersByTimeAsync(10)
    expect(transport.getRecoveryState?.().phase).toBe('recovering')
    expect(retryNow).toHaveBeenCalledTimes(1)

    await untilBackoff()
    expect(transport.getRecoveryState?.().phase).toBe('backoff')

    for (let i = 0; i < 5; i++) {
      transport.sendInput('b', 'driving')
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(retryNow).toHaveBeenCalledTimes(1)

    // After the deadline latches disconnected, typing still does not re-arm another epoch.
    await vi.advanceTimersByTimeAsync(200_000)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    transport.sendInput('c', 'driving')
    await vi.advanceTimersByTimeAsync(50)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    expect(retryNow).toHaveBeenCalledTimes(1)

    // Explicit Reconnect clears the outage latch so a key can wake the fresh outage once.
    expect(transport.retryRecovery?.()).toBe(true)
    const retryCountAfterReconnect = retryNow.mock.calls.length
    await untilBackoff()
    expect(transport.getRecoveryState?.().phase).toBe('backoff')
    transport.sendInput('d', 'driving')
    await vi.advanceTimersByTimeAsync(10)
    expect(retryNow).toHaveBeenCalledTimes(retryCountAfterReconnect + 1)
  })

  it('still wakes a host-slept pane on the next scheduled retry after an earlier wake failed', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const fake = installFakeServerPaneHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
    const fakeCall = runtimeCall.getMockImplementation()!
    let hostDown = false
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (
        hostDown &&
        (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list')
      ) {
        return UNAVAILABLE_RPC
      }
      return fakeCall(request)
    })

    const transport = await createServerPaneTransport()
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    for (let elapsed = 0; elapsed < 5_000 && !transport.isConnected(); elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(transport.isConnected()).toBe(true)

    const { RemoteRuntimePtyRecoveryState } =
      await import('./recovery/remote-runtime-pty-recovery-state')
    const retryNow = vi.spyOn(RemoteRuntimePtyRecoveryState.prototype, 'retryNow')

    // Host sleeps the terminal, then becomes unreachable while recovery enters backoff.
    await fake.sleep()
    hostDown = true
    for (
      let elapsed = 0;
      elapsed < 20_000 && transport.getRecoveryState?.().phase !== 'backoff';
      elapsed += 50
    ) {
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(transport.getRecoveryState?.().phase).toBe('backoff')

    // First key spends the outage backoff-skip latch, and that wake fails back into backoff.
    transport.sendInput('a', 'driving')
    await vi.advanceTimersByTimeAsync(10)
    expect(retryNow).toHaveBeenCalledTimes(1)
    for (
      let elapsed = 0;
      elapsed < 20_000 && transport.getRecoveryState?.().phase !== 'backoff';
      elapsed += 50
    ) {
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(transport.getRecoveryState?.().phase).toBe('backoff')

    // Host returns; typing marks the next scheduled retry as a user wake without skipping backoff again.
    hostDown = false
    transport.sendInput('b', 'driving')
    expect(retryNow).toHaveBeenCalledTimes(1)
    for (let elapsed = 0; elapsed < 10_000 && !transport.isConnected(); elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(transport.isConnected()).toBe(true)
    expect(fake.host.slept).toBe(false)
    expect(fake.host.handle).toBe('terminal-2')
    expect(retryNow).toHaveBeenCalledTimes(1)
  })

  it('delivers held keys once when the same handle recovers after outage backoff (no data loss)', async () => {
    const transport = await connectedPaneWithFakeTimers()
    let failMode = true
    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (
        failMode &&
        (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list')
      ) {
        return UNAVAILABLE_RPC
      }
      return baseImpl(request)
    })

    emitStreamError('remote runtime call queue is full')
    await vi.advanceTimersByTimeAsync(10)
    for (const ch of 'hello') {
      transport.sendInput(ch, 'driving')
      await vi.advanceTimersByTimeAsync(200)
    }
    failMode = false
    for (let elapsed = 0; elapsed < 20_000 && subscribeFrameCount() < 2; elapsed += 100) {
      await vi.advanceTimersByTimeAsync(100)
    }
    await completeSubscribe(2)
    await vi.advanceTimersByTimeAsync(50)
    transport.sendInput('!', 'driving')
    await vi.advanceTimersByTimeAsync(50)
    expect(sentText()).toBe('hello!')
  })

  it('drops held keys when a replacement handle binds without sleep proof (no wrong-process input)', async () => {
    const transport = await connectedPaneWithFakeTimers()
    let failMode = true
    const baseImpl = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (
        failMode &&
        (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list')
      ) {
        return UNAVAILABLE_RPC
      }
      return baseImpl(request)
    })

    emitStreamError('remote runtime call queue is full')
    await vi.advanceTimersByTimeAsync(10)
    for (const ch of 'rm -rf\r') {
      transport.sendInput(ch, 'driving')
      await vi.advanceTimersByTimeAsync(200)
    }
    failMode = false
    resolvedPaneHandle = 'terminal-2'
    for (let elapsed = 0; elapsed < 20_000 && subscribeFrameCount() < 2; elapsed += 100) {
      await vi.advanceTimersByTimeAsync(100)
    }
    await completeSubscribe(2)
    await vi.advanceTimersByTimeAsync(50)
    expect(sentText()).toBe('')
    expect(transport.hasUndeliveredInput?.()).toBe(false)
  })
})
