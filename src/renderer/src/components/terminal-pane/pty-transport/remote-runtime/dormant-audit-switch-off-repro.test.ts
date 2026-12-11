import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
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

function readActivationIntent(params: unknown): string {
  return params && typeof params === 'object' && 'intent' in params ? String(params.intent) : ''
}

async function createConnectedPairedTransport() {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    bufferInputUntilConnect: true,
    releasePreconnectInput: () => true
  })
  onTestFinished(() => transport.destroy?.())
  resolvedPaneHandle = 'terminal-1'
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: {}
  })
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  return transport
}

describe('switch-off parity: remote-runtime-pty-transport wake and input guards', () => {
  beforeEach(async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    resetRemoteRuntimeTransport()
    const mod = await import('./attachment/host-slept-terminals')
    mod.resetHostSleptTerminalsForTests()
  })

  it('pane reveal (wakeForUse) does not bypass backoff or flip activate intent to user', async () => {
    const transport = await createConnectedPairedTransport()
    const intents: string[] = []
    const answer = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        intents.push(readActivationIntent(request.params))
        throw new Error('runtime_rpc_queue_overloaded')
      }
      if (request.method === 'session.tabs.list') {
        throw new Error('runtime_rpc_queue_overloaded')
      }
      return answer(request)
    })

    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })

    subscriptionCallbacks?.onClose?.()
    while (transport.getRecoveryState?.().phase !== 'backoff') {
      await vi.advanceTimersByTimeAsync(50)
    }
    const attemptsAtBackoff = intents.length
    expect(intents).toEqual(['automatic'])

    transport.wakeForUse?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(intents.length).toBe(attemptsAtBackoff)
    expect(intents).not.toContain('user')
  })

  it('pane reveal (wakeForUse) does not revive a post-deadline disconnected pane', async () => {
    const transport = await createConnectedPairedTransport()
    const intents: string[] = []
    const answer = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        intents.push(readActivationIntent(request.params))
        throw new Error('remote_runtime_unavailable')
      }
      if (request.method === 'session.tabs.list') {
        throw new Error('remote_runtime_unavailable')
      }
      return answer(request)
    })

    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })

    subscriptionCallbacks?.onClose?.()
    for (let elapsed = 0; elapsed < 210_000; elapsed += 1_000) {
      if (transport.getRecoveryState?.().phase === 'disconnected') {
        break
      }
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    const attemptsAtDisconnected = intents.length

    transport.wakeForUse?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
    expect(intents.length).toBe(attemptsAtDisconnected)
  })

  it('drops held typing on handle change (A -> C) even after worktreeTerminalSleepState', async () => {
    const { applyHostSleptTerminals } = await import('./attachment/host-slept-terminals')
    applyHostSleptTerminals('env-1', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'wt-1',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-a'],
      terminalHandles: ['terminal-a']
    })

    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'web-terminal-host-tab-1',
      leafId: 'pane:1',
      bufferInputUntilConnect: true,
      releasePreconnectInput: () => true
    })
    onTestFinished(() => transport.destroy?.())

    resolvedPaneHandle = 'terminal-c'
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-a', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    transport.sendInput('rm -rf /\r', 'driving')

    await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
    const streamId = latestSubscribePayload().streamId
    subscriptionCallbacks?.onResponse({
      ok: true,
      result: { type: 'subscribed', streamId, capabilities: {} }
    })
    emitSnapshot(streamId, 'new-process$ ')
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    await vi.waitFor(() => expect(transport.hasUndeliveredInput?.()).toBe(false))

    expect(sentText()).not.toContain('rm -rf /')
  })

  it('driving keystrokes during overload backoff do not trigger immediate retries', async () => {
    const transport = await createConnectedPairedTransport()
    let activateCalls = 0
    const answer = runtimeCall.getMockImplementation()!
    runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
      if (request.method === 'session.tabs.activate') {
        activateCalls += 1
        throw new Error('runtime_rpc_queue_overloaded')
      }
      if (request.method === 'session.tabs.list') {
        throw new Error('runtime_rpc_queue_overloaded')
      }
      return answer(request)
    })

    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })

    subscriptionCallbacks?.onClose?.()
    while (transport.getRecoveryState?.().phase !== 'backoff') {
      await vi.advanceTimersByTimeAsync(50)
    }
    const baseline = activateCalls
    for (const ch of 'abcde') {
      transport.sendInput(ch, 'driving')
      await vi.advanceTimersByTimeAsync(20)
    }

    expect(activateCalls).toBe(baseline)
  })
})
