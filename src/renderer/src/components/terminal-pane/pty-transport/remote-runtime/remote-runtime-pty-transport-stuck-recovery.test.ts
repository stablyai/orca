import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from './recovery/remote-runtime-pty-recovery-limits'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
  subscribeFrameCount,
  subscribedTerminalHandles,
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

/** Answers every later Subscribe frame, as the host would. */
function answerLaterSubscribes(answer: (streamId: number) => void): void {
  subscriptionSendBinary.mockImplementation((bytes: Uint8Array) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode !== TerminalStreamOpcode.Subscribe) {
      return
    }
    const streamId = decodeTerminalStreamJson<{ streamId: number }>(frame.payload)!.streamId
    queueMicrotask(() => answer(streamId))
  })
}

function emitStreamError(streamId: number, message: string): void {
  subscriptionCallbacks?.onResponse({ ok: true, result: { type: 'error', streamId, message } })
}

function attachStream(streamId: number): void {
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'subscribed', streamId, capabilities: {} }
  })
  emitSnapshot(streamId, 'prompt$ ')
}

function hostSnapshot(terminal: string, leafId = 'pane:1'): RuntimeMobileSessionTabsResult {
  return {
    worktree: 'wt-1',
    publicationEpoch: 'epoch-ready',
    snapshotVersion: 2,
    activeGroupId: null,
    activeTabId: `host-tab-1::${leafId}`,
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: `host-tab-1::${leafId}`,
        parentTabId: 'host-tab-1',
        leafId,
        title: 'Terminal',
        isActive: true,
        status: 'ready',
        terminal
      }
    ]
  }
}

/** Holds every later call to `method` until the returned gate settles it. */
function gateRuntimeCall(method: string) {
  const gate = Promise.withResolvers<unknown>()
  const answer = runtimeCall.getMockImplementation()!
  let asked = false
  runtimeCall.mockImplementation(async (request: { method: string }) => {
    if (request.method !== method) {
      return answer(request)
    }
    asked = true
    return (await gate.promise) ?? answer(request)
  })
  return { gate, asked: () => asked }
}

/** A transient link error: the pane resubscribes without closing the stream that reported it. */
const LINK_ERROR = 'Remote terminal stream is not connected.'

async function attachServerPane() {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const events =
    await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1'
  })
  onTestFinished(() => transport.destroy?.())
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: {}
  })
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  const streamId = latestSubscribePayload().streamId
  attachStream(streamId)
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  const publish = async (terminal = 'terminal-1'): Promise<void> => {
    events.queueAcceptedWebSessionTerminalSnapshot(hostSnapshot(terminal), 'env-1')
    await vi.advanceTimersByTimeAsync(0)
  }
  return { transport, streamId, publish }
}

describe('remote pane recovery never strands in a reattaching state', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays disconnected while the host republishes a broken handle, until the user reconnects', async () => {
    const { transport, streamId, publish } = await attachServerPane()
    answerLaterSubscribes((id) => emitStreamError(id, 'terminal_handle_stale'))
    emitStreamError(streamId, 'terminal_handle_stale')
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000)
    const latched = transport.getRecoveryState?.()
    expect(latched?.phase).toBe('disconnected')

    // The first republish after the cutoff may probe the same handle once.
    await publish()
    expect(transport.getRecoveryState?.()).toMatchObject({
      phase: 'recovering',
      epoch: latched!.epoch + 1
    })
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000)
    // The host recovers the same handle, but automatic republishes no longer probe it.
    answerLaterSubscribes(attachStream)
    const subscribesBeforeRepublish = subscribeFrameCount()
    for (let i = 0; i < 3; i += 1) {
      await publish()
      expect(transport.getRecoveryState?.()).toMatchObject({
        phase: 'disconnected',
        epoch: latched!.epoch + 1
      })
    }
    expect(subscribeFrameCount()).toBe(subscribesBeforeRepublish)

    expect(transport.retryRecovery?.()).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
  })

  it('takes over a parked wait when the host publishes a replacement handle', async () => {
    const { transport, streamId, publish } = await attachServerPane()
    emitStreamError(streamId, 'terminal_handle_stale')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(transport.getRecoveryState?.()).toMatchObject({ phase: 'recovering', waiting: true })

    await publish('terminal-2')
    expect(subscribedTerminalHandles().at(-1)).toBe('terminal-2')
    // The replacement subscribe is in flight, so nothing is parked for Reconnect or online to fire over it.
    expect(transport.getRecoveryState?.().waiting).toBeUndefined()
    expect(transport.retryRecovery?.()).toBe(false)

    attachStream(latestSubscribePayload().streamId)
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
    expect(subscribedTerminalHandles().at(-1)).toBe('terminal-2')
  })

  it('latches instead of spinning when the reattach attempt fails fatally', async () => {
    const { transport, streamId } = await attachServerPane()
    answerLaterSubscribes((id) => emitStreamError(id, 'Remote terminal stream failed.'))
    emitStreamError(streamId, LINK_ERROR)
    await vi.advanceTimersByTimeAsync(20_000)

    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
  })

  it('keeps a newer reattach when an input send from before it fails fatally', async () => {
    const { transport, streamId } = await attachServerPane()
    // Without input acks, an accepted write is a one-shot RPC that can settle after recovery begins.
    const send = gateRuntimeCall('terminal.send')
    const write = transport.sendInputAccepted?.('ls\r', 'driving')
    await vi.waitFor(() => expect(send.asked()).toBe(true))
    emitStreamError(streamId, LINK_ERROR)
    await vi.waitFor(() => expect(subscribeFrameCount()).toBe(2))

    send.gate.resolve({
      ok: false,
      error: { code: 'terminal_send_failed', message: 'send failed' }
    })
    await expect(write).resolves.toBe(false)
    expect(transport.getRecoveryState?.().phase).toBe('recovering')
    attachStream(latestSubscribePayload().streamId)
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
  })

  it('ends recovery when an attach retry finds the surface closed', async () => {
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    let activations = 0
    // Only a sibling leaf remains, which proves this pane's surface is gone.
    const closed = { ok: true, result: hostSnapshot('terminal-9', 'pane:2') }
    runtimeCall.mockImplementation(async (request: { method: string }) => {
      if (request.method === 'session.tabs.activate' && (activations += 1) === 1) {
        return {
          ok: false,
          error: { code: 'runtime_unavailable', message: 'Remote Orca runtime is not connected.' }
        }
      }
      return closed
    })
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'web-terminal-host-tab-1',
      leafId: 'pane:1'
    })
    onTestFinished(() => transport.destroy?.())
    transport.attach({
      existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
      cols: 80,
      rows: 24,
      callbacks: {}
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.getRecoveryState?.().phase).toBe('backoff')
    await vi.advanceTimersByTimeAsync(5_000)

    expect(activations).toBeGreaterThan(1)
    expect(transport.getRecoveryState?.().phase).toBe('offline')
  })
})

// A stale error can land at any point while inventory answers with the same handle.
describe('a stale error racing a same-handle inventory answer', () => {
  const outcomes = new Set<'connected' | 'waiting'>()
  beforeEach(() => {
    resetRemoteRuntimeTransport()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(() => {
    // Both outcomes must occur, or the sweep missed the race window it exists for.
    expect([...outcomes].sort()).toEqual(['connected', 'waiting'])
  })

  it.each(Array.from({ length: 16 }, (_, ticks) => ticks))(
    'never spins with nothing in flight when it lands %i microtasks after the answer',
    async (ticks) => {
      const { transport, streamId } = await attachServerPane()
      answerLaterSubscribes(attachStream)
      const inventory = gateRuntimeCall('session.tabs.activate')
      emitStreamError(streamId, LINK_ERROR)
      await vi.waitFor(() => expect(inventory.asked()).toBe(true))
      inventory.gate.resolve(undefined)
      for (let i = 0; i < ticks; i += 1) {
        await Promise.resolve()
      }
      emitStreamError(streamId, 'terminal_handle_stale')
      await vi.advanceTimersByTimeAsync(20_000)

      const state = transport.getRecoveryState?.()
      if (state?.phase === 'connected') {
        outcomes.add('connected')
        return
      }
      outcomes.add('waiting')
      expect(state?.waiting).toBe(true)
      // The waiting card offers Reconnect, which must fire the parked retry.
      expect(transport.retryRecovery?.()).toBe(true)
      expect(transport.getRecoveryState?.().waiting).toBeUndefined()
    }
  )
})
