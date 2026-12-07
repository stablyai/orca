import { describe, expect, it } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import * as s from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { TerminalResumeState } from '../../terminal/session/streaming/terminal-stream-resume'
import type { MobileDisplayMode } from '../../terminal/session/mobile-terminal-model'

const noop = () => {}
const ref = <T>(current: T) => ({ current })

function mk(state: ConnectionState = 'connected', sendOk = true) {
  let seq = 0
  const sent: RpcRequestFrame[] = []
  const reg = new RpcClientStreamRegistry({
    getState: () => state,
    nextId: () => `req-${++seq}`,
    sendFrame: (p) => (sendOk ? (sent.push(p), true) : false)
  })
  const ack = (streamId: number | null = 1) =>
    reg.handleResponse({
      id: sent.at(-1)!.id,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId }
    })
  const client: RpcClient = {
    sendRequest: async () => ({ id: '0', ok: true, result: {} }),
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
  const replay = () => (reg.markForReplay(), reg.replayAfterAuthentication())
  return { client, sent, intent, ack, replay }
}

const sub = (c: RpcClient, handles: Set<string>, covered = false, terminal = 'pty-1') => {
  const vp = covered ? {} : { viewport: { cols: 48, rows: 24 } }
  const params = { terminal, client: { id: 'phone-1', type: 'mobile' }, ...vp }
  const t = s.createExplicitOpenIntentTracker(handles, terminal, covered)
  return s.subscribeMobileTerminalSafely(c, params, noop, noop, t)
}

describe('terminal.subscribe explicit-open intent invariants', () => {
  it('preserves intent until ack, consumes pending open once, and defers during passive subscribe', async () => {
    const [s1, s2, s3] = [mk(), mk(), mk()]
    const l1 = createStableLogicalRpcClient(s1.client, 'lan')
    const h = new Set(['pty-1', 'pty-chat'])
    sub(l1, h)
    s1.replay()
    await l1.migrateTo(s2.client, 'tailscale')
    expect([s1.intent(0), s1.intent(1), s2.intent(0)]).toEqual(['user', 'user', 'user'])
    s2.ack(1)
    s2.replay()
    await l1.migrateTo(s3.client, 'relay')
    expect([h.has('pty-1'), s2.intent(1), s3.intent(0)]).toEqual([false, undefined, undefined])

    const [q, c] = [mk('reconnecting', false), mk()]
    const l2 = createStableLogicalRpcClient(q.client, 'lan')
    sub(l2, new Set(['pty-1']))
    await l2.migrateTo(c.client, 'tailscale')
    c.ack(2)
    c.replay()
    sub(l2, h, true, 'pty-chat')
    c.ack(null)
    const got = [q.sent.length, c.intent(0), c.intent(1), c.intent(-1), h.has('pty-chat')]
    expect(got).toEqual([0, 'user', undefined, undefined, false])

    const calls: (s.MobileTerminalSubscribeOptions | undefined)[] = []
    const awaiting = ref<boolean | string>('tab-1')
    const explicit = new Set<string>()
    const busy = new Set(['pty-1'])
    let tornDown = 0
    const scope = {
      client: s1.client,
      clientId: 'phone-1',
      awaitingInitialRouteOpenRef: awaiting,
      activeHandleRef: ref<string | null>(null),
      setActiveHandle: noop,
      explicitOpenHandlesRef: ref(explicit),
      terminalUnsubsRef: ref(new Map<string, () => void>()),
      subscribingHandlesRef: ref(busy),
      leaseOnlyHandlesRef: ref(new Set<string>()),
      terminalModesRef: ref(new Map<string, MobileDisplayMode>()),
      unsubscribeTerminalRef: ref(() => (tornDown += 1)),
      terminalResume: new TerminalResumeState()
    }
    const apply = (id: string, terminal: string | null) =>
      s.applyActiveTabTerminalSelection({
        scope,
        active: { id, type: 'terminal', terminal },
        followsHost: false,
        pendingTabId: 'tab-1',
        unsubscribeTerminal: noop,
        subscribeToTerminal: (_h, opts) => calls.push(opts)
      })
    apply('tab-old', 'pty-old')
    apply('tab-1', null)
    apply('tab-1', 'pty-1')
    apply('tab-1', 'pty-1')
    expect([calls, awaiting.current]).toEqual([[undefined, { intent: 'user' }, undefined], false])
    s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' })
    expect([tornDown, explicit.has('pty-1')]).toEqual([0, true])
    busy.delete('pty-1')
    const replay = s.consumeDeferredExplicitOpen(scope, 'pty-1', false, false)
    const passive = s.consumeDeferredExplicitOpen(scope, 'pty-2', false, false)
    expect([replay, tornDown, passive]).toEqual([true, 1, false])
  })
})
