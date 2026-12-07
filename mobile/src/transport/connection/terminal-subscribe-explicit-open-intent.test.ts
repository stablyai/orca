import { describe, expect, it, vi } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import {
  createExplicitOpenIntentTracker,
  subscribeMobileTerminalSafely
} from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

function createDirectSession(state: ConnectionState, sendOk = true) {
  let nextSeq = 0
  const sentFrames: RpcRequestFrame[] = []
  const registry = new RpcClientStreamRegistry({
    getState: () => state,
    nextId: () => `req-${++nextSeq}`,
    sendFrame: (payload) => (sendOk ? (sentFrames.push(payload), true) : false)
  })
  const client: RpcClient = {
    sendRequest: vi.fn(async () => ({ id: '0', ok: true as const, result: {} })),
    subscribe: (method, params, onData, opts) => registry.subscribe(method, params, onData, opts),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (state === 'connected' ? 1_700_000_000_000 : null),
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  const ack = (streamId: number | null = 1) =>
    registry.handleResponse({
      id: sentFrames.at(-1)!.id,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId }
    })
  const replay = () => (registry.markForReplay(), registry.replayAfterAuthentication())
  return { client, sentFrames, ack, replay }
}

function subscribeExplicit(
  logical: RpcClient,
  handles: Set<string>,
  covered = false,
  ptyId = 'pty-1'
) {
  const tracker = createExplicitOpenIntentTracker(handles, ptyId, covered)
  subscribeMobileTerminalSafely(
    logical,
    {
      terminal: ptyId,
      client: { id: 'phone-1', type: 'mobile' },
      ...(covered ? {} : { viewport: { cols: 48, rows: 24 } })
    },
    () => {},
    () => {},
    tracker
  )
}

describe('terminal.subscribe explicit-open intent replay stripping', () => {
  it('preserves intent: user across unacknowledged replays and strips it after host subscribed ack', async () => {
    const session1 = createDirectSession('connected')
    const logical = createStableLogicalRpcClient(session1.client, 'lan')
    const explicitOpenHandles = new Set(['pty-1'])
    subscribeExplicit(logical, explicitOpenHandles)
    expect(session1.sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    // Reconnect and path migration before host ack keep intent: user.
    session1.replay()
    expect(session1.sentFrames[1]?.params).toMatchObject({ intent: 'user' })
    const session2 = createDirectSession('connected')
    await logical.migrateTo(session2.client, 'tailscale')
    expect(session2.sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    // Once host acknowledges subscribed, intent clears and subsequent replays stay passive.
    session2.ack(1)
    expect(explicitOpenHandles.has('pty-1')).toBe(false)
    session2.replay()
    expect(session2.sentFrames[1]?.params).not.toHaveProperty('intent')
    const session3 = createDirectSession('connected')
    await logical.migrateTo(session3.client, 'relay')
    expect(session3.sentFrames[0]?.params).not.toHaveProperty('intent')
  })

  it('sends intent: user after migrating a queued subscribe and drops latent intent on covered lease ack', async () => {
    const explicitOpenHandles = new Set(['pty-1', 'pty-chat'])
    const reconnecting = createDirectSession('reconnecting', false)
    const logical = createStableLogicalRpcClient(reconnecting.client, 'lan')
    subscribeExplicit(logical, explicitOpenHandles)
    expect(reconnecting.sentFrames).toHaveLength(0)

    const connected = createDirectSession('connected')
    await logical.migrateTo(connected.client, 'tailscale')
    expect(connected.sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    connected.ack(2)
    expect(explicitOpenHandles.has('pty-1')).toBe(false)
    connected.replay()
    expect(connected.sentFrames[1]?.params).not.toHaveProperty('intent')

    // A chat-covered lease never sends intent and drops latent intent once acknowledged.
    subscribeExplicit(logical, explicitOpenHandles, true, 'pty-chat')
    expect(connected.sentFrames.at(-1)?.params).not.toHaveProperty('intent')
    connected.ack(null)
    expect(explicitOpenHandles.has('pty-chat')).toBe(false)
  })
})
