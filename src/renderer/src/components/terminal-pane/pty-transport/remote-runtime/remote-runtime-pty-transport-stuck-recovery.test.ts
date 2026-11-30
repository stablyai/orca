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

const sameHandleSnapshot: RuntimeMobileSessionTabsResult = {
  worktree: 'wt-1',
  publicationEpoch: 'epoch-ready',
  snapshotVersion: 2,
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
      terminal: 'terminal-1'
    }
  ]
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
  const publishSameHandle = async (): Promise<void> => {
    events.queueAcceptedWebSessionTerminalSnapshot(sameHandleSnapshot, 'env-1')
    await vi.advanceTimersByTimeAsync(0)
  }
  return { transport, streamId, publishSameHandle }
}

describe('remote pane recovery never strands in a reattaching state', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays disconnected when the host keeps republishing the same broken handle after the cutoff', async () => {
    const { transport, streamId, publishSameHandle } = await attachServerPane()
    answerLaterSubscribes((id) => emitStreamError(id, 'terminal_handle_stale'))
    emitStreamError(streamId, 'terminal_handle_stale')
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000)
    const latched = transport.getRecoveryState?.()
    expect(latched?.phase).toBe('disconnected')

    // The first republish after the cutoff may probe the same handle once.
    await publishSameHandle()
    expect(transport.getRecoveryState?.()).toMatchObject({
      phase: 'recovering',
      epoch: latched!.epoch + 1
    })
    await vi.advanceTimersByTimeAsync(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS + 1_000)
    for (let i = 0; i < 3; i += 1) {
      await publishSameHandle()
      expect(transport.getRecoveryState?.()).toMatchObject({
        phase: 'disconnected',
        epoch: latched!.epoch + 1
      })
    }
  })

  // A stale error can land at any point while inventory answers with the same handle.
  it.each(Array.from({ length: 16 }, (_, ticks) => ticks))(
    'never spins with nothing in flight when a stale error lands %i microtasks after inventory answers',
    async (ticks) => {
      const { transport, streamId } = await attachServerPane()
      answerLaterSubscribes(attachStream)
      const inventory = Promise.withResolvers<void>()
      const answerInventory = runtimeCall.getMockImplementation()!
      let inventoryAsked = false
      runtimeCall.mockImplementation(async (request: { method: string }) => {
        if (request.method === 'session.tabs.activate') {
          inventoryAsked = true
          await inventory.promise
        }
        return answerInventory(request)
      })
      emitStreamError(streamId, LINK_ERROR)
      await vi.waitFor(() => expect(inventoryAsked).toBe(true))
      inventory.resolve()
      for (let i = 0; i < ticks; i += 1) {
        await Promise.resolve()
      }
      emitStreamError(streamId, 'terminal_handle_stale')
      await vi.advanceTimersByTimeAsync(20_000)

      const state = transport.getRecoveryState?.()
      if (state?.phase !== 'connected') {
        expect(state?.waiting).toBe(true)
        // The waiting card offers Reconnect, which must fire the parked retry.
        expect(transport.retryRecovery?.()).toBe(true)
        expect(transport.getRecoveryState?.().waiting).toBeUndefined()
      }
    }
  )

  it('latches instead of spinning when the reattach attempt fails fatally', async () => {
    const { transport, streamId } = await attachServerPane()
    answerLaterSubscribes((id) => emitStreamError(id, 'Remote terminal stream failed.'))
    emitStreamError(streamId, LINK_ERROR)
    await vi.advanceTimersByTimeAsync(20_000)

    expect(transport.getRecoveryState?.().phase).toBe('disconnected')
  })
})
