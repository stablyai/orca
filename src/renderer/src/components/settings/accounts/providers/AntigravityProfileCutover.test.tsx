// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { AntigravityAccountState as AgyState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type * as RL from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget as Owner } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type * as AgyClient from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { startAntigravityChatSignIn } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY as CAP } from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import * as SI from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { NativeChatSignInStrip } from '../../../native-chat/host-access/NativeChatSignInStrip'
import * as SM from '../../../status-bar/accounts/antigravity-switcher-model'
import { AntigravitySwitcherMenu } from '../../../status-bar/accounts/AntigravitySwitcherMenu'
import { AntigravityAccountSignIn } from './AntigravityAccountSignIn'
import { agyAccountView } from './antigravity-account-view'

type H = { onEvent: (e: unknown) => void }
type AgyUsage = RL.AntigravityAccountUsage
type Limits = RL.ProviderRateLimits
const M = vi.hoisted(() => {
  const [ok, okT] = [() => Promise.resolve(undefined), () => Promise.resolve(true)]
  const f = { rpc: vi.fn(), resp: vi.fn(), accts: vi.fn(), lSub: vi.fn(), si: vi.fn() }
  f.rpc.mockResolvedValue({ updates: [], current: [], channelLags: [] })
  const m = {
    rpc: { callRuntimeRpc: f.rpc, callRuntimeRpcResponse: f.resp },
    cap: { assertRuntimeEnvironmentCapability: ok, runtimeEnvironmentSupportsCapability: okT }
  }
  return { f, m, maps: { streams: new Map<string, H>(), login: new Map<string, H>() } }
})
const { f: F } = M
const [LOCAL, HOST_T] = [{ kind: 'local' } as const, { runtime: 'host' } as const]
const env = (environmentId: string): Owner => ({ kind: 'environment', environmentId })
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => M.m.rpc)
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => M.m.cap)
vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', async (orig) => {
  const actual = await orig<typeof AgyClient>()
  const reg = (m: Map<string, H>) => (o: Owner, h: H) => {
    const k = o.kind === 'local' ? '' : o.environmentId
    return (m.set(k, h), Promise.resolve({ unsubscribe: () => m.get(k) === h && m.delete(k) }))
  }
  const callSI = (...a: Parameters<typeof actual.callAntigravityChatSignIn>) =>
    M.f.si.getMockImplementation() ? M.f.si(...a) : actual.callAntigravityChatSignIn(...a)
  const subL = (o: Owner, h: H) => (M.f.lSub(o), reg(M.maps.login)(o, h))
  return {
    ...actual,
    callAntigravityAccounts: (...a: unknown[]) => M.f.accts(...a),
    callAntigravityChatSignIn: callSI,
    subscribeAntigravityChatSignIn: reg(M.maps.streams),
    subscribeAntigravityLoginChanges: subL
  }
})
afterEach(() => {
  cleanup()
  M.maps.streams.clear()
  M.maps.login.clear()
  ;[F.si, F.accts, F.lSub].forEach((fn) => fn.mockReset())
  vi.clearAllMocks()
})

const em = (id: string) => `${id}@e.com`
const A0 = { authMethod: 'oauth-personal', createdAt: 1, updatedAt: 2 }
const acc = (id: string, r = false) => ({ ...A0, id, email: em(id), subject: id, needsReauth: r })
const ST0 = { activeAccountId: null, currentAccount: null, profileAccounts: true as const }
const mk = (a: AgyState['accounts'], s: string | null, x?: Partial<AgyState>): AgyState => ({
  ...ST0,
  accounts: a,
  selectedAccountId: s,
  ...x
})
const W = { usedPercent: 22, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
const L0 = { provider: 'antigravity' as const, session: null, updatedAt: 1000, error: null }
const M0 = { source: 'cli' as const, attemptedSources: ['cli' as const] }
const lim = (id?: string | null, c = 0, b = false): Limits => {
  const bill = b ? { chatBilledMethod: 'gemini-api-key' as const } : {}
  const acct = { id: id ?? null, email: id ? em(id) : null }
  const usageMetadata = id === undefined ? undefined : { ...M0, account: acct, ...bill }
  const rateLimitResetCredits = c ? { availableCount: c, nextExpiresAt: null } : undefined
  const buckets = b ? [] : [{ name: 'G', group: 'G', ...W }]
  const status = b ? ('unavailable' as const) : ('ok' as const)
  const extra = { weekly: b ? null : W, buckets, status, rateLimitResetCredits, usageMetadata }
  return { ...L0, ...extra }
}
const uRow = (id: string, a: boolean, s: boolean, r = false, rl: Limits | null = null) => ({
  rateLimits: rl,
  accountId: id,
  email: em(id),
  active: a,
  selected: s,
  needsReauth: r
})
const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>)
const retries = () => screen.queryAllByRole('button', { name: 'Sign in again' })
const OU = { accounts: null, remoteOwner: null, refreshRemote: null }
type Ids = { active: string | null; selected: string | null; live: string | null }
const runModel = (st: AgyState | null, s: AgyUsage[], ids: Ids, p: Limits, prof = true) => {
  const f = { profileMode: prof, readOnlySystemDefault: false, launchesUse: null }
  return SM.buildAntigravitySwitcherModel(st, s, ids, p, f, translate)
}
const URL_V = 'https://accounts.google.com/v3/signin/confirmidentifier'
const VF0 = { phase: 'failed', error: 'v', verificationRequired: true }
const vf = (flowId: string | null, intent?: 'signIn' | 'changeAccount') =>
  intent ? { flowId, ...VF0, intent, verificationUrl: URL_V } : { flowId, ...VF0 }
const emit = (k: string, rt: string, rev: number, flow: Record<string, unknown> | null) =>
  act(() =>
    M.maps.streams.get(k)?.onEvent({ runtimeId: rt, revision: rev, auth: 'signedOut', flow })
  )
const loginEvt = (k: string, loginRevision: number, followId: string) =>
  act(async () => void M.maps.login.get(k)?.onEvent({ loginRevision, followId }))
const ctrlRef: { current: SI.AntigravityChatSignInControls | null } = { current: null }
const chatStrip = (host: Owner, view: ReturnType<typeof SI.useAntigravityChatSignIn>) => {
  const st = { prompt: 'failed' as const, view, agent: 'antigravity' as const, host }
  return <NativeChatSignInStrip agentLabel="Antigravity" state={st} />
}
const StripOnly = ({ target }: { target: Owner }) =>
  chatStrip(target, SI.useAntigravityChatSignIn(target))
function Both({ target }: { target: Owner }) {
  const view = SI.useAntigravityChatSignIn(target)
  const list = useAgyAccountList(target, HOST_T, { follow: true, quiet: false })
  const guard = !list.fresh || list.state?.profileAccounts === true
  const s = SI.useAntigravityChatSignInControls({
    owner: target,
    disabled: false,
    profileMode: guard
  })
  ctrlRef.current = s
  return (
    <>
      <AntigravityAccountSignIn signIn={s} busy={false} profileMode={guard} />
      {chatStrip(target, view)}
    </>
  )
}

describe('Antigravity profile UI cutover invariants', () => {
  it('fails closed for targeted remote Start without signInIntent while keeping untargeted fallback', async () => {
    const { callAntigravityChatSignIn: call } =
      await import('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client')
    const [remote, caps] = [env('old-remote'), { capabilities: [CAP] }]
    F.resp.mockImplementation((_o, _m, _p, o) => {
      const result = { resolved: o?.paramsForStatus?.(caps) }
      return Promise.resolve({ result, _meta: { runtimeId: 'rt' } })
    })
    const bad = call(remote, 'Start', { intent: 'signIn', accountId: 'b' })
    await expect(bad).rejects.toThrow(/specific Antigravity account/i)
    const fb = await call<{ resolved: unknown }>(remote, 'Start', { intent: 'signIn' })
    expect(fb.result.resolved).toBeUndefined()
  })

  it('bounds closed-submenu visits, groups Signed out, and keeps isolated/legacy card readings paired', () => {
    const owner = { target: LOCAL, wslHostDistro: null }
    for (const n of [100, 1_000]) {
      let visits = 0
      const raw = Array.from({ length: n }, (_, i) => uRow(`a-${i}`, i === n - 1, i === n - 1))
      const get = (t: AgyUsage[], p: string | symbol, r: unknown) => {
        visits += typeof p === 'string' && /^\d+$/.test(p) ? 1 : 0
        return Reflect.get(t, p, r)
      }
      const rl = createEmptyRateLimitState({ antigravityAccounts: new Proxy(raw, { get }) })
      const p = {
        asSubmenu: true,
        triggerContent: <span>Agy</span>,
        antigravity: lim(`a-${n - 1}`)
      }
      const menu = <AntigravitySwitcherMenu {...p} ownerUsage={{ ...OU, owner, rateLimits: rl }} />
      wrap(
        <DropdownMenu open>
          <DropdownMenuContent>{menu}</DropdownMenuContent>
        </DropdownMenu>
      )
      expect(visits).toBe(0)
      cleanup()
    }
    const rows = [uRow('a', false, true, true), uRow('b', false, false)]
    const fb = runModel(null, rows, { active: null, selected: 'a', live: null }, lim(null))
    expect([fb.rows.map((r) => r.id), fb.firstSignedOut]).toEqual([[null, 'b', 'a'], 2])
    const [stB, sA] = [mk([acc('a'), acc('b')], 'b'), lim('a', 2)]
    const idB = { active: null, selected: 'b', live: 'a' }
    const m1 = runModel(stB, [], idB, sA)
    const m2 = runModel(mk(stB.accounts, null), [], { active: null, selected: null, live: 'a' }, sA)
    for (const [m, l] of [
      [m1, 'b@e.com'],
      [m2, 'System default']
    ] as const) {
      const got = [m.accountLabel, m.cardProvider.buckets, m.cardProvider.rateLimitResetCredits]
      expect(got).toEqual([l, [], undefined])
    }
    const lm0 = SM.antigravityLiveReadingMatchesAccount
    expect([lm0(lim(null), 'b'), lm0(lim(null), null), lm0(lim(), 'b')]).toEqual([
      false,
      true,
      true
    ])
    const billed = lim('a', 0, true)
    const mb = runModel(stB, [], idB, billed)
    expect([mb.cardProvider, mb.accountLabel]).toEqual([billed, 'Gemini API key'])
    const leg = mk(stB.accounts, 'b', { activeAccountId: 'b', profileAccounts: undefined })
    const sRow = [uRow('b', true, true, false, lim('b', 5))]
    const lm = runModel(leg, sRow, { active: 'b', selected: 'b', live: 'a' }, sA, false)
    expect([lm.accountLabel, lm.cardProvider]).toEqual(['a@e.com', sA])
    const aReauth = [uRow('a', false, false, true, lim('a'))]
    const pv = agyAccountView(mk([acc('a', true)], null), lim(null), aReauth)
    expect([Boolean(pv.systemLimits), pv.readings.has('a')]).toEqual([true, false])
  })

  it('guards ambiguous/stale verification Retry on Settings & Chat and skips Chat List/login watch on known retries', async () => {
    const legSt = mk([acc('b')], 'b', { activeAccountId: 'b', profileAccounts: undefined })
    const profSt = mk([acc('b', true)], 'b')
    let seq = 0
    F.si.mockImplementation((_o, _a, p) => {
      const flowId = `rf-${++seq}`
      const fl = { flowId, phase: 'starting', intent: p.intent }
      const status = { revision: seq * 2, auth: 'signedOut', flow: fl }
      return Promise.resolve({ result: { flowId, status }, _meta: { runtimeId: 'rt-1' } })
    })
    const perfHost = env('chat-perf')
    const st3 = () => [retries().length, F.accts.mock.calls.length, F.lSub.mock.calls.length]
    const step = (rev: number, fl: Record<string, unknown>, want: number[]) => (
      emit('chat-perf', 'rt-1', rev, fl),
      expect(st3()).toEqual(want)
    )
    wrap(<StripOnly target={perfHost} />)
    step(1, { flowId: 'f0', phase: 'failed', error: 'err' }, [0, 0, 0])
    await act(() => startAntigravityChatSignIn(perfHost, 'signIn', { accountId: 'b' }))
    step(3, vf('rf-1', 'signIn'), [1, 0, 0])
    step(4, vf('f-add', 'changeAccount'), [1, 0, 0])
    const cold = Promise.withResolvers<AgyState>()
    F.accts.mockReturnValueOnce(cold.promise)
    emit('chat-perf', 'rt-1', 5, vf(null))
    await waitFor(() => expect(F.accts).toHaveBeenCalledTimes(1))
    expect(st3()).toEqual([0, 1, 0])
    await act(async () => void cold.reject(new Error('offline')))
    expect(retries()).toHaveLength(0)
    F.accts.mockResolvedValueOnce(legSt)
    emit('chat-perf', 'rt-p2', 6, vf(null))
    await waitFor(() => expect(retries()).toHaveLength(1))
    expect(st3()).toEqual([1, 2, 0])
    cleanup()

    const rcHost = env('env-rc')
    const [pB, pAdd] = [{ intent: 'signIn', accountId: 'b' }, { intent: 'changeAccount' }]
    const emRc = (rev: number, fl: Record<string, unknown>) => emit('env-rc', 'rt-1', rev, fl)
    const tryRaw = () =>
      act(() => void (ctrlRef.current?.startForAccount(false), ctrlRef.current?.start()))
    const checkN = (n: number, p: Record<string, unknown>) =>
      waitFor(() => expect(F.si).toHaveBeenNthCalledWith(n, rcHost, 'Start', p))
    F.accts.mockResolvedValue(legSt)
    wrap(<Both target={rcHost} />)
    emRc(1, vf(null))
    await loginEvt('env-rc', 0, 'old')
    await waitFor(() => expect(retries()).toHaveLength(2))
    const delayed = Promise.withResolvers<AgyState>()
    F.accts.mockReturnValueOnce(delayed.promise)
    await loginEvt('env-rc', 0, 'new')
    expect(retries()).toHaveLength(0)
    tryRaw()
    expect(F.si).toHaveBeenCalledTimes(1)
    await act(async () => void delayed.reject(new Error('reconnect failed')))
    expect(retries()).toHaveLength(0)
    act(() => ctrlRef.current?.reauthenticate('b'))
    await checkN(2, pB)
    for (const [rev, fid, idx, n] of [
      [5, 'rf-2', 0, 3],
      [7, 'rf-3', 1, 4]
    ] as const) {
      emRc(rev, vf(fid, 'signIn'))
      expect(retries()).toHaveLength(2)
      fireEvent.click(retries()[idx])
      await checkN(n, pB)
    }
    act(() => ctrlRef.current?.startForAccount(true))
    await checkN(5, pAdd)
    emRc(11, vf('rf-5', 'changeAccount'))
    expect(retries()).toHaveLength(2)
    fireEvent.click(retries()[0])
    await checkN(6, pAdd)
    emRc(13, vf(null))
    const n0 = F.accts.mock.calls.length
    F.accts.mockResolvedValueOnce(profSt)
    await loginEvt('env-rc', 1, 'new')
    await waitFor(() => expect(F.accts).toHaveBeenCalledTimes(n0 + 1))
    expect(retries()).toHaveLength(0)
    emRc(14, vf('f-old', 'signIn'))
    expect(retries()).toHaveLength(0)
    tryRaw()
    expect(F.si).toHaveBeenCalledTimes(6)
    F.accts.mockResolvedValueOnce(legSt)
    await loginEvt('env-rc', 2, 'new')
    await waitFor(() => expect(retries()).toHaveLength(2))
  })
})
