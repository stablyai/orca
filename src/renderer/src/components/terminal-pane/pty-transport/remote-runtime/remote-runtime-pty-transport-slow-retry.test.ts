import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ wslHostStatuses: {}, tabsByWorktree: {} }) }
}))

let hostStatuses = new Map<string, unknown>()
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => hostStatuses
}))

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

/** A transient link error: the pane resubscribes without closing the stream that reported it. */
const LINK_ERROR = 'Remote terminal stream is not connected.'

async function attachServerPane(onRecoveryStateChange = vi.fn()) {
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
    callbacks: { onRecoveryStateChange }
  })
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  const streamId = latestSubscribePayload().streamId
  attachStream(streamId)
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  const publish = async (terminal = 'terminal-1'): Promise<void> => {
    events.queueAcceptedWebSessionTerminalSnapshot(hostSnapshot(terminal), 'env-1')
    await vi.advanceTimersByTimeAsync(0)
  }
  return { transport, streamId, publish, onRecoveryStateChange }
}

const CUTOFF_MS = REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000

/** The host is unreachable: every call fails as a lost connection and the stream reports no link. */
function loseHost(streamId: number): () => void {
  const reachable = runtimeCall.getMockImplementation()!
  runtimeCall.mockImplementation(async () => ({
    ok: false,
    error: { code: 'remote_runtime_unavailable', message: 'Remote Orca runtime is not connected.' }
  }))
  answerLaterSubscribes((id) => emitStreamError(id, LINK_ERROR))
  emitStreamError(streamId, LINK_ERROR)
  return () => {
    runtimeCall.mockImplementation(reachable)
    answerLaterSubscribes(attachStream)
  }
}

describe('remote pane keeps a slow retry after the recovery cutoff', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    hostStatuses = new Map()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('reattaches by itself when the path returns long after the cutoff, with no wake event', async () => {
    const { transport, streamId, onRecoveryStateChange } = await attachServerPane()
    const hostReturns = loseHost(streamId)
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.()).toMatchObject({ phase: 'disconnected', autoRetry: true })

    const callsAtCutoff = runtimeCall.mock.calls.length
    onRecoveryStateChange.mockClear()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    // 60s, 120s, then every 300s: a dead path costs a handful of bounded attempts and no pane re-render.
    const calls = runtimeCall.mock.calls.slice(callsAtCutoff).map(([request]) => request.method)
    const attempts = calls.filter((method) => method === 'session.tabs.activate').length
    expect(attempts).toBeGreaterThanOrEqual(3)
    expect(attempts).toBeLessThanOrEqual(5)
    // Each attempt is the existing 15s handle wait, polled about once a second.
    expect(calls.length).toBeLessThanOrEqual(attempts * 20)
    expect(onRecoveryStateChange).not.toHaveBeenCalled()
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')

    hostReturns()
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
    expect(runtimeCall.mock.calls.some(([request]) => request.method === 'terminal.create')).toBe(
      false
    )

    // The next outage is retried the same way; nothing from this one carries over.
    const hostReturnsAgain = loseHost(latestSubscribePayload().streamId)
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.()).toMatchObject({ phase: 'disconnected', autoRetry: true })
    hostReturnsAgain()
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
  })

  it('attaches once to the handle a restarted host republished, never creating a second terminal', async () => {
    const { transport, streamId } = await attachServerPane()
    loseHost(streamId)
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')

    // The host came back with the same shell under a new handle; nothing tells the pane.
    resolvedPaneHandle = 'terminal-2'
    runtimeCall.mockImplementation(async (request: { method: string }) =>
      request.method === 'session.tabs.list'
        ? { ok: true, result: hostSnapshot('terminal-2') }
        : { ok: true, result: { terminal: { handle: 'terminal-2' } } }
    )
    answerLaterSubscribes(attachStream)
    await vi.advanceTimersByTimeAsync(6 * 60_000)

    expect(transport.getRecoveryState?.().phase).toBe('connected')
    expect(subscribedTerminalHandles().filter((handle) => handle === 'terminal-2')).toHaveLength(1)
    expect(runtimeCall.mock.calls.some(([request]) => request.method === 'terminal.create')).toBe(
      false
    )
  })

  it('reattaches without a click when a host restart ends inside the fast window', async () => {
    const { transport, streamId } = await attachServerPane()
    const hostReturns = loseHost(streamId)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(transport.getRecoveryState?.().phase).not.toBe('disconnected')

    hostReturns()
    await vi.advanceTimersByTimeAsync(45_000)
    expect(transport.getRecoveryState?.().phase).toBe('connected')
  })

  it('ends the pane instead of retrying when the restarted host says the terminal is gone', async () => {
    const { transport, streamId } = await attachServerPane()
    const hostReturns = loseHost(streamId)
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.()).toMatchObject({ phase: 'disconnected', autoRetry: true })

    hostReturns()
    answerLaterSubscribes((id) => emitStreamError(id, 'terminal_gone'))
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(transport.getRecoveryState?.().phase).toBe('ended')
    const subscribesAtEnd = subscribeFrameCount()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(subscribeFrameCount()).toBe(subscribesAtEnd)
  })

  it('makes no attempt on a host the user disconnected', async () => {
    const { transport, streamId } = await attachServerPane()
    loseHost(streamId)
    // No status and a closed control connection is how a manual disconnect reads.
    hostStatuses = new Map([['env-1', { status: null, remoteControl: { state: 'closed' } }]])
    await vi.advanceTimersByTimeAsync(CUTOFF_MS + 30_000)
    expect(transport.getRecoveryState?.()).toEqual(expect.not.objectContaining({ autoRetry: true }))
    const callsAtCutoff = runtimeCall.mock.calls.length
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(runtimeCall.mock.calls.length).toBe(callsAtCutoff)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
  })

  it('stops probing a host that refuses the client outright', async () => {
    const { transport, streamId } = await attachServerPane()
    loseHost(streamId)
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    runtimeCall.mockImplementation(async () => ({
      ok: false,
      error: { code: 'unauthorized', message: 'This device is no longer paired.' }
    }))
    const callsAtCutoff = runtimeCall.mock.calls.length
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    // The first probe's first call is the only one.
    expect(runtimeCall.mock.calls.length - callsAtCutoff).toBe(1)
    expect(transport.getRecoveryState?.()).toEqual(expect.not.objectContaining({ autoRetry: true }))
  })

  it('does not spin on a broken handle the host keeps republishing', async () => {
    const { transport, streamId, publish } = await attachServerPane()
    answerLaterSubscribes((id) => emitStreamError(id, 'terminal_handle_stale'))
    emitStreamError(streamId, 'terminal_handle_stale')
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')

    // The first republish after the cutoff may reattach the same handle once.
    await publish()
    await vi.advanceTimersByTimeAsync(CUTOFF_MS)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')

    const subscribesBeforeRepublish = subscribeFrameCount()
    for (let i = 0; i < 20; i += 1) {
      await publish()
    }
    expect(subscribeFrameCount()).toBe(subscribesBeforeRepublish)
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')

    // The host answers, so it is reachable: one probe at most, then nothing keeps it awake.
    const callsBeforeHour = runtimeCall.mock.calls.length
    for (let minute = 0; minute < 60; minute += 1) {
      await publish()
      await vi.advanceTimersByTimeAsync(60_000)
    }
    const activations = runtimeCall.mock.calls
      .slice(callsBeforeHour)
      .filter(([request]) => request.method === 'session.tabs.activate')
    expect(activations.length).toBeLessThanOrEqual(1)
    expect(transport.getRecoveryState?.()).toEqual(expect.not.objectContaining({ autoRetry: true }))
    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
  })
})
