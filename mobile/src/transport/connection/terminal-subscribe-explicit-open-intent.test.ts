import { describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import {
  buildMobileTerminalSubscribeParams,
  createExplicitOpenIntentTracker,
  createMobileTerminalStreamLifetime,
  reconcileVisibleTerminalSubscriptions,
  subscribeMobileTerminalSafely
} from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

type SentFrame = { id: string; method: string; params: unknown }

function createDirectSession(args: {
  state: ConnectionState
  sendFrame: (frame: SentFrame) => boolean
}): RpcClient {
  let nextSeq = 0
  const registry = new RpcClientStreamRegistry({
    getState: () => args.state,
    nextId: () => `req-${++nextSeq}`,
    sendFrame: (payload) => args.sendFrame(payload as SentFrame)
  })
  return {
    request: vi.fn(async () => ({})),
    subscribe: (method, params, onData, options) =>
      registry.subscribe(method, params, onData, options),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => args.state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (args.state === 'connected' ? Date.now() : null),
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
}

describe('terminal.subscribe explicit-open intent across migration and reconciliation', () => {
  it('preserves intent: user when a direct send fails synchronously during migrateTo, then strips it after send succeeds', async () => {
    const explicitOpenHandles = new Set<string>(['pty-1'])
    const sentFrames: SentFrame[] = []
    let failNextSend = true

    const initialSession = createDirectSession({
      state: 'reconnecting',
      sendFrame: () => false
    })
    const logical = createStableLogicalRpcClient(initialSession, 'lan')

    const secondSession = createDirectSession({
      state: 'connected',
      sendFrame: (frame) => {
        sentFrames.push(frame)
        if (failNextSend) {
          failNextSend = false
          return false
        }
        return true
      }
    })

    const unsubs = new Map<string, () => void>()
    let recoveryCalls = 0
    const subscribeHandle = (handle: string) => {
      const tracker = createExplicitOpenIntentTracker(explicitOpenHandles, handle, false)
      const lifetime = createMobileTerminalStreamLifetime({
        isSubscriptionCurrent: () => true,
        currentTerminal: () => undefined,
        scheduleDelayedAction: vi.fn(),
        onEnd: () => {
          unsubs.get(handle)?.()
          unsubs.delete(handle)
          explicitOpenHandles.delete(handle)
          tracker.restoreIfUnsent()
          recoveryCalls += 1
        }
      })
      const stopStream = subscribeMobileTerminalSafely(
        logical,
        buildMobileTerminalSubscribeParams({
          handle,
          clientId: 'mobile-1',
          viewport: { cols: 48, rows: 30 },
          capabilities: {},
          resumeParams: {},
          snapshotByteBudget: undefined,
          userOpenIntent: tracker.userOpenIntent
        }),
        (result) => {
          const data = result as Record<string, unknown>
          if (data.type === 'end' || data.type === 'error') {
            lifetime.end()
          }
        },
        lifetime.end,
        { onSent: tracker.markSent }
      )
      const unsub = lifetime.wrapUnsubscribe(stopStream)
      if (lifetime.isCurrent()) {
        unsubs.set(handle, unsub)
      } else {
        unsub()
      }
    }

    // 1. Queued while initial session is disconnected — onSent has not fired yet.
    subscribeHandle('pty-1')
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    // 2. migrateTo replays onto secondSession where direct sendFrame returns false synchronously.
    await logical.migrateTo(secondSession, 'tailscale')

    expect(sentFrames).toHaveLength(1)
    expect(sentFrames[0]?.params).toMatchObject({ terminal: 'pty-1', intent: 'user' })
    expect(recoveryCalls).toBe(1)
    expect(unsubs.has('pty-1')).toBe(false)
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    // 3. Recovery retry sends intent: 'user' and succeeds — marker is now consumed.
    subscribeHandle('pty-1')
    expect(sentFrames).toHaveLength(2)
    expect(sentFrames[1]?.params).toMatchObject({ terminal: 'pty-1', intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(false)

    // 4. Subsequent migration replays passively without intent: 'user'.
    const thirdFrames: SentFrame[] = []
    const thirdSession = createDirectSession({
      state: 'connected',
      sendFrame: (frame) => {
        thirdFrames.push(frame)
        return true
      }
    })
    await logical.migrateTo(thirdSession, 'lan')
    expect(thirdFrames).toHaveLength(1)
    expect(thirdFrames[0]?.params).toMatchObject({ terminal: 'pty-1' })
    expect((thirdFrames[0]?.params as Record<string, unknown> | undefined)?.intent).toBeUndefined()
  })

  it('keeps explicit-open intent across a lagging snapshot while pending selection still wants the terminal', () => {
    const explicitOpenHandles = new Set<string>(['pty-pending', 'pty-stale'])
    let pendingHandle: string | null = 'pty-pending'

    reconcileVisibleTerminalSubscriptions({
      visible: ['pty-other'],
      connState: 'connected',
      previousConnState: 'connected',
      subscribedHandles: new Map(),
      explicitOpenHandles,
      isPendingSelected: (handle) => handle === pendingHandle,
      canResume: () => false,
      unsubscribeTerminal: vi.fn(),
      subscribeToTerminal: vi.fn()
    })

    expect(explicitOpenHandles.has('pty-pending')).toBe(true)
    expect(explicitOpenHandles.has('pty-stale')).toBe(false)

    // Once the pending selection clears without becoming visible, reconciliation drops the marker.
    pendingHandle = null
    reconcileVisibleTerminalSubscriptions({
      visible: ['pty-other'],
      connState: 'connected',
      previousConnState: 'connected',
      subscribedHandles: new Map(),
      explicitOpenHandles,
      isPendingSelected: (handle) => handle === pendingHandle,
      canResume: () => false,
      unsubscribeTerminal: vi.fn(),
      subscribeToTerminal: vi.fn()
    })

    expect(explicitOpenHandles.has('pty-pending')).toBe(false)
  })
})
