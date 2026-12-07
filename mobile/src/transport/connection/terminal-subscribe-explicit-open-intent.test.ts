import { describe, expect, it } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import * as s from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { TerminalResumeState } from '../../terminal/session/streaming/terminal-stream-resume'
import type { PendingSessionSelection } from '../../session/tabs/pending-session-selection'

type Opt = s.MobileTerminalSubscribeOptions
type Sel = PendingSessionSelection | null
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
  const ack = (streamId: number | null = 1) => {
    const result = { type: 'subscribed', streamId }
    reg.handleResponse({ id: sent.at(-1)!.id, ok: true, streaming: true, result })
  }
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
  it('preserves intent until ack, applies route opens, and survives doc release', async () => {
    const [s1, s2, s3] = [mk(), mk(), mk()]
    const l1 = createStableLogicalRpcClient(s1.client, 'lan')
    const h = new Set(['pty-1', 'pty-chat', 'pty-doc'])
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
    sub(l2, h, false, 'pty-doc')()
    sub(l2, h, false, 'pty-doc')
    c.ack(3)
    sub(l2, h, false, 'pty-doc')
    const qGot = [q.sent.length, c.intent(0), c.intent(1), c.intent(2), h.has('pty-chat')]
    expect(qGot).toEqual([0, 'user', undefined, undefined, false])
    const dGot = [c.intent(3), c.intent(5), c.intent(6), h.has('pty-doc')]
    expect(dGot).toEqual(['user', 'user', undefined, false])
    const calls: (Opt | undefined)[] = []
    const awaiting = ref<boolean | string>('tab-1')
    const explicit = new Set<string>()
    const busy = new Set(['pty-1'])
    let tornDown = 0
    const scope = {
      client: s1.client,
      clientId: 'phone-1',
      awaitingInitialRouteOpenRef: awaiting,
      activeHandleRef: ref<string | null>(null),
      activeSessionTabTypeRef: ref<'terminal' | 'markdown' | null>(null),
      activeSessionTabIdRef: ref<string | null>('tab-p'),
      visibleTerminalHandlesRef: ref<readonly string[]>(['pty-doc']),
      pendingSelectionRef: ref<Sel>(null),
      subscribeToTerminal: (_h: string, o?: Opt) => calls.push(o),
      explicitOpenHandlesRef: ref(explicit),
      subscribingHandlesRef: ref(busy),
      unsubscribeTerminalRef: ref(() => (tornDown += 1)),
      terminalResume: new TerminalResumeState()
    }
    const apply = (id: string, terminal: string | null) => {
      const tab = { id, type: 'terminal', terminal }
      s.applyActiveTabTerminalSelection(scope, tab, false, 'tab-1', noop)
    }
    apply('tab-old', 'pty-old')
    apply('tab-1', null)
    apply('tab-1', 'pty-1')
    apply('tab-1', 'pty-1')
    expect([calls, awaiting.current]).toEqual([[undefined, { intent: 'user' }, undefined], false])
    s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' })
    busy.delete('pty-1')
    const d1 = s.consumeDeferredExplicitOpen(scope, 'pty-1', false, false)
    const d2 = s.consumeDeferredExplicitOpen(scope, 'pty-2', false, false)
    expect([explicit.has('pty-1'), d1, tornDown, d2]).toEqual([true, true, 1, false])
    const rCalls: string[] = []
    const rSub = (x: string, o?: Opt) => (rCalls.push(x), s.noteExplicitTerminalOpen(scope, x, o))
    const run = (arm: boolean, id: string | null, t: 'terminal' | 'markdown') => {
      awaiting.current = arm
      scope.activeHandleRef.current = id
      scope.activeSessionTabTypeRef.current = t
      s.applyPendingRouteOpen(scope, rSub)
      return awaiting.current
    }
    const r = [run(false, 'pty-1', 'terminal'), run(true, 'pty-1', 'terminal')]
    const r2 = [run(true, null, 'terminal'), run(true, null, 'markdown')]
    expect([rCalls, ...r, ...r2]).toEqual([['pty-1'], false, false, 'tab-p', false])
    const keep = (vis: readonly string[], pend: Sel) => {
      scope.visibleTerminalHandlesRef.current = vis
      scope.pendingSelectionRef.current = pend
      return s.preservesExplicitOpenOnRelease(scope, 'pty-doc')
    }
    const pend = { kind: 'terminal' as const, handle: 'pty-doc', tabId: 't1' }
    expect([keep(['pty-doc'], null), keep([], pend), keep([], null)]).toEqual([true, true, false])
  })
})
