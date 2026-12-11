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
const layoutOwner = vi.hoisted(() => ({ isMain: true }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return layoutOwner.isMain
  }
}))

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
    layoutOwner.isMain = true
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
    layoutOwner.isMain = true
    resetRemoteRuntimeTransport()
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
  })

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
    layoutOwner.isMain = true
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

describe('layout-owner switch off restores 1.4.287 behaviour (STA-22534, STA-22535)', () => {
  const UNAVAILABLE_RPC = {
    ok: false,
    error: {
      code: 'remote_runtime_unavailable',
      message: 'Remote Orca runtime is not connected.'
    }
  }

  beforeEach(async () => {
    layoutOwner.isMain = false
    resetRemoteRuntimeTransport()
    resolvedPaneHandle = 'terminal-1'
    ;(await import('./attachment/host-slept-terminals')).resetHostSleptTerminalsForTests()
    vi.restoreAllMocks()
  })

  it('STA-22534: gates applyHostSleptTerminals and drops held typing on handle change across attach and reconnect', async () => {
    const { applyHostWorkspaceRowEvent } =
      await import('@/hooks/ipc-events/workspace-catalog/worktree-metadata-set-events')
    const { isHostSleptTerminal } = await import('./attachment/host-slept-terminals')
    const commitSleep = (): void => {
      applyHostWorkspaceRowEvent('env-1', {
        type: 'worktreeTerminalSleepState',
        worktreeId: 'wt-1',
        generation: 1,
        phase: 'committed',
        ptyIds: ['pty-1'],
        terminalHandles: ['terminal-1']
      })
    }
    commitSleep()
    expect(isHostSleptTerminal('env-1', 'terminal-1')).toBe(false)

    // Attach path: held typing for slept terminal-1 must be discarded when the host resolves terminal-3.
    const { state } = recordActivations()
    let releaseAttach = (): void => {}
    state.gate = new Promise<void>((resolve) => {
      releaseAttach = resolve
    })
    const attaching = await createServerPaneTransport()
    resolvedPaneHandle = 'terminal-3'
    attaching.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    attaching.sendInput('rm -rf /intended-for-A\r', 'driving')
    expect(attaching.hasUndeliveredInput?.()).toBe(true)
    state.gate = null
    releaseAttach()
    await completeSubscribe(1)
    await vi.waitFor(() => expect(attaching.isConnected()).toBe(true))
    await vi.waitFor(() => expect(attaching.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).toBe('')
    attaching.sendInput('echo after-attach\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after-attach\r'))
    attaching.destroy?.()

    // Reconnect path: mounted pane sees host sleep + handle change and discards held typing.
    resetRemoteRuntimeTransport()
    resolvedPaneHandle = 'terminal-1'
    const mounted = await createServerPaneTransport()
    mounted.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(mounted.isConnected()).toBe(true))
    subscriptionSendBinary.mockClear()

    commitSleep()
    const reconnect = recordActivations()
    let releaseReconnect = (): void => {}
    reconnect.state.gate = new Promise<void>((resolve) => {
      releaseReconnect = resolve
    })
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(reconnect.intents).toEqual(['automatic']))
    mounted.sendInput('echo typed-at-A\r', 'driving')
    resolvedPaneHandle = 'terminal-3'
    reconnect.state.gate = null
    releaseReconnect()
    await completeSubscribe(1)
    await vi.waitFor(() => expect(mounted.isConnected()).toBe(true))
    await vi.waitFor(() => expect(mounted.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).toBe('')
    mounted.sendInput('echo after-reconnect\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo after-reconnect\r'))
  })

  it('STA-22535: keeps 1.4.287 reconnect backoff and post-deadline latch while typing during an outage', async () => {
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
      if (
        request.method === 'session.tabs.activate' ||
        request.method === 'session.tabs.list' ||
        request.method === 'terminal.resolvePane'
      ) {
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
      if (i === 5) {
        transport.wakeForUse?.()
      }
      await vi.advanceTimersByTimeAsync(200)
    }

    expect(retryNow).not.toHaveBeenCalled()
    expect(activateCalls - baseline).toBe(4)

    // Advance past the 180.75s auto-recovery deadline: typing must not re-open a new epoch.
    await vi.advanceTimersByTimeAsync(200_000)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    const callsAtDisconnect = activateCalls
    transport.sendInput('c', 'driving')
    void transport.sendInputAccepted?.('d', 'driving')
    transport.wakeForUse?.()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    expect(retryNow).not.toHaveBeenCalled()
    expect(activateCalls).toBe(callsAtDisconnect)
  })

  it('two clients: sleep, wake, then restart drops held typing on every handle change with switch off', async () => {
    const { applyHostWorkspaceRowEvent } =
      await import('@/hooks/ipc-events/workspace-catalog/worktree-metadata-set-events')
    const { isHostSleptTerminal } = await import('./attachment/host-slept-terminals')

    // Client A connects to terminal-1 while host sleeps it.
    resolvedPaneHandle = 'terminal-1'
    const clientA = await createServerPaneTransport()
    clientA.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await completeSubscribe(1)
    await vi.waitFor(() => expect(clientA.isConnected()).toBe(true))
    subscriptionSendBinary.mockClear()

    // Host announces sleep of terminal-1; switch-off ignores the sleep registry.
    applyHostWorkspaceRowEvent('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    expect(isHostSleptTerminal('env-1', 'terminal-1')).toBe(false)

    // Client A wakes onto terminal-2 (same handle-change path during reconnect): held keys are dropped.
    const wakeReconnect = recordActivations()
    let releaseWake = (): void => {}
    wakeReconnect.state.gate = new Promise<void>((resolve) => {
      releaseWake = resolve
    })
    subscriptionCallbacks?.onClose?.()
    await vi.waitFor(() => expect(wakeReconnect.intents).toEqual(['automatic']))
    clientA.sendInput('echo wake-typed\r', 'driving')
    resolvedPaneHandle = 'terminal-2'
    wakeReconnect.state.gate = null
    releaseWake()
    await completeSubscribe(1)
    await vi.waitFor(() => expect(clientA.isConnected()).toBe(true))
    await vi.waitFor(() => expect(clientA.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).toBe('')
    clientA.destroy?.()

    // Client B restarts the woken terminal into terminal-3 while remounted Client A holds keys typed at terminal-2.
    resetRemoteRuntimeTransport()
    resolvedPaneHandle = 'terminal-3'
    const clientAAfterRestart = await createServerPaneTransport()
    clientAAfterRestart.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-2', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    clientAAfterRestart.sendInput('echo restart-typed\r', 'driving')
    await completeSubscribe(1)
    await vi.waitFor(() => expect(clientAAfterRestart.isConnected()).toBe(true))
    await vi.waitFor(() => expect(clientAAfterRestart.hasUndeliveredInput?.()).toBe(false))
    expect(sentText()).toBe('')
    clientAAfterRestart.sendInput('echo live-on-3\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo live-on-3\r'))
  })
})
