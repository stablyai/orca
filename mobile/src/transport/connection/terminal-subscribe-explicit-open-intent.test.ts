import { describe, expect, it } from 'vitest'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'
import type { ConnectionState } from './connection-state'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../rpc/rpc-client-stream-registry'
import * as s from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { TerminalResumeState } from '../../terminal/session/streaming/terminal-stream-resume'
const [noop, flush] = [() => {}, () => new Promise<void>((r) => setTimeout(r, 0))]
const ref = <T>(current: T) => ({ current })
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const prop = (v: unknown, k: string) => (obj(v) ? v[k] : undefined)
function mk(state: ConnectionState = 'connected', sendOk = true, mode = 'ok') {
  let seq = 0
  const [sent, reqs]: [RpcRequestFrame[], [string, unknown][]] = [[], []]
  const reg = new RpcClientStreamRegistry({
    getState: () => state,
    nextId: () => `req-${++seq}`,
    sendFrame: (p) => (sendOk ? (sent.push(p), true) : false)
  })
  const ack = (streamId: number | null = 1) => {
    const result = { type: 'subscribed', streamId }
    reg.handleResponse({ id: sent.at(-1)!.id, ok: true, streaming: true, result })
  }
  const ok = { id: '0', ok: true as const, result: { updated: mode === 'ok', applied: false } }
  const client: RpcClient = {
    sendRequest: async (m, p) => (
      reqs.push([m, p]),
      mode === 'fail' ? Promise.reject(new Error('drop')) : ok
    ),
    subscribe: (m, p, cb, o) => reg.subscribe(m, p, cb, o),
    updateTerminalSubscriptionViewport: noop,
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => noop,
    notifyForeground: noop,
    close: noop
  }
  const intent = (i = -1) => prop(sent.at(i)?.params, 'intent')
  const replay = () => (reg.markForReplay(), reg.replayAfterAuthentication())
  return { client, sent, reqs, intent, ack, replay }
}
const sub = (c: RpcClient, handles: Set<string>, cov = false, terminal = 'pty-1') => {
  const vp = cov ? {} : { viewport: { cols: 48, rows: 24 } }
  const p = { terminal, client: { id: 'phone-1', type: 'mobile' }, ...vp }
  const t = s.createExplicitOpenIntentTracker(handles, terminal, cov)
  return s.subscribeMobileTerminalSafely(c, p, noop, noop, t)
}
describe('terminal.subscribe explicit-open intent invariants', () => {
  it('preserves intent until ack, retries failed claims, and strips on replay', async () => {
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
    const [explicit, busy] = [new Set<string>(), new Set(['pty-1'])]
    const unsubs = new Map<string, () => void>()
    const modes = new Map<string, 'auto' | 'phone' | 'desktop'>()
    let [tornDown, resubbed] = [0, 0]
    const scope = {
      client: s1.client,
      clientId: 'phone-1',
      viewportRef: ref<{ cols: number; rows: number } | null>({ cols: 48, rows: 24 }),
      terminalUnsubsRef: ref(unsubs),
      terminalModesRef: ref(modes),
      explicitOpenHandlesRef: ref(explicit),
      subscribingHandlesRef: ref(busy),
      unsubscribeTerminalRef: ref((x: string) => (unsubs.delete(x), (tornDown += 1))),
      terminalResume: new TerminalResumeState()
    }
    s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' })
    busy.delete('pty-1')
    const d1 = s.consumeDeferredExplicitOpen(scope, 'pty-1', false, false)
    const d2 = s.consumeDeferredExplicitOpen(scope, 'pty-2', false, false)
    expect([explicit.has('pty-1'), d1, d2, tornDown]).toEqual([true, true, false, 1])
    explicit.clear()
    unsubs.set('pty-1', noop)
    modes.set('pty-1', 'phone')
    s.noteExplicitTerminalOpen(scope, 'pty-1')
    s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' })
    const mid = [explicit.has('pty-1'), s.hasPendingViewportClaim(explicit, 'pty-1')]
    await flush()
    const ok = [explicit.has('pty-1'), s.hasPendingViewportClaim(explicit, 'pty-1'), tornDown]
    const retries: unknown[] = []
    for (const mode of ['fail', 'miss']) {
      scope.client = mk('connected', true, mode).client
      unsubs.set('pty-1', noop)
      s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' }, () => (resubbed += 1))
      await flush()
      retries.push([explicit.has('pty-1'), unsubs.has('pty-1'), tornDown, resubbed])
    }
    scope.client = s1.client
    unsubs.set('pty-1', noop)
    modes.set('pty-1', 'desktop')
    s.noteExplicitTerminalOpen(scope, 'pty-1', { intent: 'user' })
    const claim = s1.reqs.map(([m, p]) => [m, prop(p, 'claim')])
    expect([...mid, ...ok]).toEqual([true, true, false, false, 1])
    expect(retries.flat()).toEqual([true, false, 2, 1, true, false, 3, 2])
    const fin = [claim, tornDown, explicit.has('pty-1')]
    expect(fin).toEqual([[['terminal.updateViewport', true]], 4, true])
  })
})
