import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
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

  it('delivers them once, before later keys, when the host slept the old terminal', async () => {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-1'],
      terminalHandles: ['terminal-1']
    })
    const transport = await openPaneTypingBeforeBind()
    transport.sendInput('echo after\r', 'driving')
    await vi.waitFor(() => expect(sentText()).toBe('echo typed\recho after\r'))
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
