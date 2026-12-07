import { describe, expect, it, vi } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import { createExplicitOpenIntentTracker } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

function createDirectSession(state: ConnectionState, sendOk = true) {
  let nextSeq = 0
  const sentFrames: RpcRequestFrame[] = []
  const registry = new RpcClientStreamRegistry({
    getState: () => state,
    nextId: () => `req-${++nextSeq}`,
    sendFrame: (payload) => {
      if (sendOk) {
        sentFrames.push(payload)
      }
      return sendOk
    }
  })
  const client: RpcClient = {
    sendRequest: vi.fn(async () => ({ id: '0', ok: true as const, result: {} })),
    subscribe: (method, params, onData, options) =>
      registry.subscribe(method, params, onData, options),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (state === 'connected' ? 1_700_000_000_000 : null),
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, registry, sentFrames }
}

function subscribeExplicit(
  logical: RpcClient,
  explicitOpenHandles: Set<string>,
  ptyId = 'pty-1'
): void {
  const tracker = createExplicitOpenIntentTracker(explicitOpenHandles, ptyId, false)
  logical.subscribe(
    'terminal.subscribe',
    {
      terminal: ptyId,
      client: { id: 'phone-1', type: 'mobile' },
      viewport: { cols: 48, rows: 24 },
      intent: 'user'
    },
    () => {},
    { onSent: tracker.markSent }
  )
}

describe('terminal.subscribe explicit-open intent replay stripping', () => {
  it('strips intent: user after the first wire write so reconnect and migration replays stay passive', async () => {
    const session1 = createDirectSession('connected')
    const logical = createStableLogicalRpcClient(session1.client, 'lan')
    const explicitOpenHandles = new Set<string>(['pty-1'])
    subscribeExplicit(logical, explicitOpenHandles)

    expect(session1.sentFrames).toHaveLength(1)
    expect(session1.sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(false)

    // Same-socket reconnect replay must omit intent.
    session1.registry.markForReplay()
    session1.registry.replayAfterAuthentication()
    expect(session1.sentFrames).toHaveLength(2)
    expect(session1.sentFrames[1]?.params).not.toHaveProperty('intent')

    // Path migration replay must also omit intent.
    const session2 = createDirectSession('connected')
    await logical.migrateTo(session2.client, 'tailscale')
    expect(session2.sentFrames).toHaveLength(1)
    expect(session2.sentFrames[0]?.params).not.toHaveProperty('intent')
  })

  it('sends intent: user on first wire write after migrating a queued subscribe, then strips subsequent replays', async () => {
    const explicitOpenHandles = new Set<string>(['pty-1'])
    const reconnecting = createDirectSession('reconnecting', false)
    const logical = createStableLogicalRpcClient(reconnecting.client, 'lan')
    subscribeExplicit(logical, explicitOpenHandles)

    expect(reconnecting.sentFrames).toHaveLength(0)
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    const connected = createDirectSession('connected')
    await logical.migrateTo(connected.client, 'tailscale')
    expect(connected.sentFrames).toHaveLength(1)
    expect(connected.sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(false)

    connected.registry.markForReplay()
    connected.registry.replayAfterAuthentication()
    expect(connected.sentFrames).toHaveLength(2)
    expect(connected.sentFrames[1]?.params).not.toHaveProperty('intent')
  })
})
