import { describe, expect, it, vi } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import { createExplicitOpenIntentTracker } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

function createDirectSession(args: {
  state: ConnectionState
  sendFrame: (frame: RpcRequestFrame) => boolean
}): { client: RpcClient; registry: RpcClientStreamRegistry } {
  let nextSeq = 0
  const registry = new RpcClientStreamRegistry({
    getState: () => args.state,
    nextId: () => `req-${++nextSeq}`,
    sendFrame: (payload) => args.sendFrame(payload)
  })
  const client: RpcClient = {
    sendRequest: vi.fn(async () => ({ id: '0', ok: true as const, result: {} })),
    subscribe: (method, params, onData, options) =>
      registry.subscribe(method, params, onData, options),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => args.state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (args.state === 'connected' ? 1_700_000_000_000 : null),
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, registry }
}

describe('terminal.subscribe explicit-open intent replay stripping', () => {
  it('strips intent: user after the first wire write so reconnect and migration replays stay passive', async () => {
    const sentFrames: RpcRequestFrame[] = []
    const session1 = createDirectSession({
      state: 'connected',
      sendFrame: (frame) => {
        sentFrames.push(frame)
        return true
      }
    })
    const logical = createStableLogicalRpcClient(session1.client, 'lan')

    const explicitOpenHandles = new Set<string>(['pty-1'])
    const tracker = createExplicitOpenIntentTracker(explicitOpenHandles, 'pty-1', false)

    logical.subscribe(
      'terminal.subscribe',
      {
        terminal: 'pty-1',
        client: { id: 'phone-1', type: 'mobile' },
        viewport: { cols: 48, rows: 24 },
        intent: 'user'
      },
      () => {},
      { onSent: tracker.markSent }
    )

    expect(sentFrames).toHaveLength(1)
    expect(sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(false)

    // Same-socket reconnect replay must omit intent.
    session1.registry.markForReplay()
    session1.registry.replayAfterAuthentication()
    expect(sentFrames).toHaveLength(2)
    expect(sentFrames[1]?.params).not.toHaveProperty('intent')

    // Path migration replay must also omit intent.
    const migratedFrames: RpcRequestFrame[] = []
    const session2 = createDirectSession({
      state: 'connected',
      sendFrame: (frame) => {
        migratedFrames.push(frame)
        return true
      }
    })
    await logical.migrateTo(session2.client, 'tailscale')
    expect(migratedFrames).toHaveLength(1)
    expect(migratedFrames[0]?.params).not.toHaveProperty('intent')
  })

  it('sends intent: user on first wire write after migrating a queued subscribe, then strips subsequent replays', async () => {
    const explicitOpenHandles = new Set<string>(['pty-1'])
    const sentFrames: RpcRequestFrame[] = []

    const reconnecting = createDirectSession({
      state: 'reconnecting',
      sendFrame: () => false
    })
    const logical = createStableLogicalRpcClient(reconnecting.client, 'lan')
    const tracker = createExplicitOpenIntentTracker(explicitOpenHandles, 'pty-1', false)

    logical.subscribe(
      'terminal.subscribe',
      {
        terminal: 'pty-1',
        client: { id: 'phone-1', type: 'mobile' },
        viewport: { cols: 48, rows: 24 },
        intent: 'user'
      },
      () => {},
      { onSent: tracker.markSent }
    )

    expect(sentFrames).toHaveLength(0)
    expect(explicitOpenHandles.has('pty-1')).toBe(true)

    const connected = createDirectSession({
      state: 'connected',
      sendFrame: (frame) => {
        sentFrames.push(frame)
        return true
      }
    })
    await logical.migrateTo(connected.client, 'tailscale')

    expect(sentFrames).toHaveLength(1)
    expect(sentFrames[0]?.params).toMatchObject({ intent: 'user' })
    expect(explicitOpenHandles.has('pty-1')).toBe(false)

    connected.registry.markForReplay()
    connected.registry.replayAfterAuthentication()
    expect(sentFrames).toHaveLength(2)
    expect(sentFrames[1]?.params).not.toHaveProperty('intent')
  })
})
