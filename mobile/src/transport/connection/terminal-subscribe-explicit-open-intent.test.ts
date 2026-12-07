import { describe, expect, it } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import {
  createExplicitOpenIntentTracker,
  subscribeMobileTerminalSafely
} from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

const noop = () => {}

function createSession(state: ConnectionState, sendOk = true) {
  let seq = 0
  const sent: RpcRequestFrame[] = []
  const reg = new RpcClientStreamRegistry({
    getState: () => state,
    nextId: () => `req-${++seq}`,
    sendFrame: (p) => (sendOk ? (sent.push(p), true) : false)
  })
  const client: RpcClient = {
    sendRequest: async () => ({ id: '0', ok: true as const, result: {} }),
    subscribe: (m, p, cb, o) => reg.subscribe(m, p, cb, o),
    updateTerminalSubscriptionViewport: noop,
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (state === 'connected' ? 1_700_000_000_000 : null),
    onStateChange: () => noop,
    notifyForeground: noop,
    close: noop
  }
  const intent = (i = -1) => {
    const p = sent.at(i)?.params
    return typeof p === 'object' && p !== null && 'intent' in p ? p.intent : undefined
  }
  const ack = (streamId: number | null = 1) =>
    reg.handleResponse({
      id: sent.at(-1)!.id,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId }
    })
  const replay = () => (reg.markForReplay(), reg.replayAfterAuthentication())
  return { client, sent, intent, ack, replay }
}

const sub = (logical: RpcClient, handles: Set<string>, covered = false, ptyId = 'pty-1') =>
  subscribeMobileTerminalSafely(
    logical,
    {
      terminal: ptyId,
      client: { id: 'phone-1', type: 'mobile' },
      ...(covered ? {} : { viewport: { cols: 48, rows: 24 } })
    },
    noop,
    noop,
    createExplicitOpenIntentTracker(handles, ptyId, covered)
  )

describe('terminal.subscribe explicit-open intent invariants', () => {
  it('preserves intent across unacked replays/migrations and strips after host ack', async () => {
    const s1 = createSession('connected')
    const logical = createStableLogicalRpcClient(s1.client, 'lan')
    const handles = new Set(['pty-1', 'pty-chat'])
    sub(logical, handles)
    s1.replay()
    const s2 = createSession('connected')
    await logical.migrateTo(s2.client, 'tailscale')
    expect([s1.intent(0), s1.intent(1), s2.intent(0)]).toEqual(['user', 'user', 'user'])
    s2.ack(1)
    s2.replay()
    const s3 = createSession('connected')
    await logical.migrateTo(s3.client, 'relay')
    expect([handles.has('pty-1'), s2.intent(1), s3.intent(0)]).toEqual([
      false,
      undefined,
      undefined
    ])

    const queued = createSession('reconnecting', false)
    const logical2 = createStableLogicalRpcClient(queued.client, 'lan')
    sub(logical2, new Set(['pty-1']))
    expect(queued.sent).toHaveLength(0)
    const conn = createSession('connected')
    await logical2.migrateTo(conn.client, 'tailscale')
    conn.ack(2)
    conn.replay()
    sub(logical2, handles, true, 'pty-chat')
    conn.ack(null)
    expect([conn.intent(0), conn.intent(1), conn.intent(-1), handles.has('pty-chat')]).toEqual([
      'user',
      undefined,
      undefined,
      false
    ])
  })
})
