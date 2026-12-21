// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { AntigravityAccountState as AgyState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  AntigravityAccountUsage as AgyUsage,
  ProviderRateLimits as Limits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type * as AgyClient from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import {
  useAntigravityChatSignIn,
  useAntigravityChatSignInControls,
  type AntigravityChatSignInControls as SignInCtrl
} from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { NativeChatSignInStrip } from '../../../native-chat/host-access/NativeChatSignInStrip'
import {
  antigravityLiveReadingMatchesAccount,
  buildAntigravitySwitcherModel
} from '../../../status-bar/accounts/antigravity-switcher-model'
import { AntigravitySwitcherMenu } from '../../../status-bar/accounts/AntigravitySwitcherMenu'
import { AntigravityChatSwitcherMenu } from '../../../status-bar/accounts/AntigravityChatSwitcherMenu'
import { AntigravityAccountSignIn } from './AntigravityAccountSignIn'
import { AntigravityAccountsSection } from './AntigravityAccountsSection'
import { AntigravityAgyAccountRows } from './AntigravityAgyAccountRows'
import { agyAccountView } from './antigravity-account-view'

const M = vi.hoisted(() => {
  const noop = () => {}
  const ok = () => Promise.resolve(undefined)
  const okT = () => Promise.resolve(true)
  const list: { current: AgyState | null } = { current: null }
  return {
    rpc: vi.fn().mockResolvedValue({ updates: [], current: [], channelLags: [] }),
    rpcResp: vi.fn(),
    select: vi.fn(),
    list,
    streams: new Map<string, { onEvent: (e: unknown) => void }>(),
    signIn: vi.fn(),
    noop,
    ok,
    okT,
    auth: { gateway: null, otherMethods: [], skipsGoogleLogin: false, edit: noop, retry: noop },
    det: { detectedIds: ['antigravity'], isRefreshing: false, refresh: noop },
    list0: { error: null, shown: true, refresh: ok, captureSequence: () => 1 }
  }
})
const { okT, noop } = M
const LOCAL = { kind: 'local' as const }

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: M.rpc,
  callRuntimeRpcResponse: M.rpcResp
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  assertRuntimeEnvironmentCapability: M.ok,
  runtimeEnvironmentSupportsCapability: M.okT
}))
vi.mock('@/runtime/rpc/compatibility/use-runtime-environment-capability', () => ({
  useRuntimeEnvironmentCapability: () => true
}))
vi.mock('@/lib/agent-session/launch/inventory/useDetectedAgents', () => ({
  useDetectedAgents: () => M.det
}))
vi.mock('../../../provider-accounts/use-antigravity-chat-auth', () => ({
  useAntigravityChatAuth: () => M.auth
}))
vi.mock('../../../provider-accounts/AntigravityChatAuthMethodRow', () => ({
  AntigravityChatAuthMethodRow: () => null
}))
vi.mock('@/runtime/provider-accounts/sign-in/agy-account-list-store', () => ({
  useAgyAccountList: () => {
    const s = M.list.current
    const a = s?.activeAccountId ?? null
    const sel = s?.selectedAccountId ?? null
    const apply = (n: AgyState) => void (M.list.current = n)
    return { ...M.list0, state: s, activeAccountId: a, selectedAccountId: sel, apply }
  }
}))
vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', async (orig) => {
  const actual = await orig<typeof AgyClient>()
  const sub = (o: RuntimeClientTarget, h: { onEvent: (e: unknown) => void }) => {
    const k = o.kind === 'local' ? '' : o.environmentId
    M.streams.set(k, h)
    return Promise.resolve({ unsubscribe: () => M.streams.get(k) === h && M.streams.delete(k) })
  }
  return {
    ...actual,
    selectAntigravityAccount: (...a: unknown[]) => M.select(...a),
    callAntigravityChatSignIn: (...a: Parameters<typeof actual.callAntigravityChatSignIn>) =>
      M.signIn.getMockImplementation() ? M.signIn(...a) : actual.callAntigravityChatSignIn(...a),
    subscribeAntigravityChatSignIn: sub
  }
})

afterEach(() => {
  cleanup()
  M.list.current = null
  M.streams.clear()
  M.signIn.mockReset()
  vi.clearAllMocks()
})

const em = (id: string) => `${id}@e.com`
const A0 = { authMethod: 'oauth-personal', createdAt: 1, updatedAt: 2 }
const acc = (id: string, r = false) => ({ ...A0, id, email: em(id), subject: id, needsReauth: r })
const ST0 = { activeAccountId: null, currentAccount: null, profileAccounts: true as const }
type Accs = AgyState['accounts']
const mkState = (
  accounts: Accs,
  selectedAccountId: string | null,
  x?: Partial<AgyState>
): AgyState => ({ ...ST0, accounts, selectedAccountId, ...x })
const W = { usedPercent: 22, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
const L0 = { provider: 'antigravity' as const, session: null, updatedAt: 1000, error: null }
const M0 = { source: 'cli' as const, attemptedSources: ['cli' as const] }
const lim = (id?: string | null, c = 0, billed = false): Limits => {
  const acct = { id: id ?? null, email: id ? em(id) : null }
  const bill = billed ? { chatBilledMethod: 'gemini-api-key' as const } : {}
  const md = id === undefined ? undefined : { ...M0, account: acct, ...bill }
  const rc = c ? { availableCount: c, nextExpiresAt: null } : undefined
  const b = billed ? [] : [{ name: 'G', group: 'G', ...W }]
  const st = billed ? ('unavailable' as const) : ('ok' as const)
  return {
    ...L0,
    weekly: billed ? null : W,
    buckets: b,
    status: st,
    rateLimitResetCredits: rc,
    usageMetadata: md
  }
}
const uRow = (id: string, a: boolean, s: boolean, r = false, rl?: Limits): AgyUsage => {
  const rateLimits = rl ?? null
  return { rateLimits, accountId: id, email: em(id), active: a, selected: s, needsReauth: r }
}
const C0 = { canCopy: false, copyText: okT, status: 'idle' as const, feedbackId: undefined }
const F1 = { flow: null, known: true, auth: 'signedOut' as const, signingIn: false, ownFlow: false }
const F2 = { url: null, line: null, verification: null, targetAccountId: null }
const F3 = { requestError: null, alert: null, action: 'signIn' as const, pending: false }
const F4 = { copy: C0, copyLabel: 'Copy', signInDisabled: false, recoveryDisabled: false }
const F5 = { startForAccount: noop, start: noop, addAccount: noop, reauthenticate: noop }
const F6 = { cancel: noop, dismissError: noop, send: noop, canRetryVerification: true }
const F0: SignInCtrl = { ...F1, ...F2, ...F3, ...F4, ...F5, ...F6 }
const stubSignIn = (o?: Partial<SignInCtrl>): SignInCtrl => ({ ...F0, ...o })
const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>)
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(btn(name))
const FLAGS = { profileMode: true, readOnlySystemDefault: false, launchesUse: null }
const OU = { accounts: null, remoteOwner: null, refreshRemote: null }
type Ids = { active: string | null; selected: string | null; live: string | null }
const runModel = (st: AgyState | null, s: AgyUsage[], ids: Ids, p: Limits, prof = true) =>
  buildAntigravitySwitcherModel(st, s, ids, p, { ...FLAGS, profileMode: prof }, translate)

describe('Antigravity profile UI cutover invariants', () => {
  it('fails closed for targeted remote Start without signInIntent while keeping untargeted fallback', async () => {
    const { callAntigravityChatSignIn } =
      await import('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client')
    const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'old-remote' }
    const caps = { capabilities: [ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY] }
    M.rpcResp.mockImplementation((_o, _m, _p, opts) => {
      const resolved = opts?.paramsForStatus?.(caps)
      return Promise.resolve({ result: { resolved }, _meta: { runtimeId: 'rt' } })
    })
    const bad = callAntigravityChatSignIn(remote, 'Start', { intent: 'signIn', accountId: 'b' })
    await expect(bad).rejects.toThrow(/specific Antigravity account/i)
    const arg = { intent: 'signIn' as const }
    const fb = await callAntigravityChatSignIn<{ resolved: unknown }>(remote, 'Start', arg)
    expect(fb.result.resolved).toBeUndefined()
  })

  it('bounds closed-submenu visits, groups Signed out, and keeps isolated/legacy card readings paired', () => {
    const owner = { target: LOCAL, wslHostDistro: null }
    for (const n of [100, 1_000]) {
      let visits = 0
      const raw = Array.from({ length: n }, (_, i) => uRow(`a-${i}`, i === n - 1, i === n - 1))
      const counted = new Proxy(raw, {
        get: (t, p, r) => {
          visits += typeof p === 'string' && /^\d+$/.test(p) ? 1 : 0
          return Reflect.get(t, p, r)
        }
      })
      const rateLimits = createEmptyRateLimitState({ antigravityAccounts: counted })
      const ownerUsage = { ...OU, owner, rateLimits }
      const mp = {
        asSubmenu: true,
        triggerContent: <span>Agy</span>,
        antigravity: lim(`a-${n - 1}`)
      }
      wrap(
        <DropdownMenu open>
          <DropdownMenuContent>
            <AntigravitySwitcherMenu {...mp} ownerUsage={ownerUsage} />
          </DropdownMenuContent>
        </DropdownMenu>
      )
      expect(visits).toBe(0)
      cleanup()
    }
    const rows = [uRow('a', false, true, true), uRow('b', false, false)]
    const fb = runModel(null, rows, { active: null, selected: 'a', live: null }, lim(null))
    expect([fb.rows.map((r) => r.id), fb.firstSignedOut]).toEqual([[null, 'b', 'a'], 2])

    const stB = mkState([acc('a'), acc('b')], 'b')
    const sA = lim('a', 2)
    const idB = { active: null, selected: 'b', live: 'a' }
    const m1 = runModel(stB, [], idB, sA)
    const st0 = mkState(stB.accounts, null)
    const m2 = runModel(st0, [], { active: null, selected: null, live: 'a' }, sA)
    const exp = (m: typeof m1, label: string) => {
      const p = m.cardProvider
      expect([m.accountLabel, p.buckets, p.rateLimitResetCredits]).toEqual([label, [], undefined])
    }
    exp(m1, 'b@e.com')
    exp(m2, 'System default')
    const match = antigravityLiveReadingMatchesAccount
    expect([match(lim(null), 'b'), match(lim(null), null), match(lim(), 'b')]).toEqual([
      false,
      true,
      true
    ])
    const billed = lim('a', 0, true)
    const mBill = runModel(stB, [], idB, billed)
    expect([mBill.cardProvider, mBill.accountLabel]).toEqual([billed, 'Gemini API key'])
    const legSt = mkState(stB.accounts, 'b', { activeAccountId: 'b', profileAccounts: undefined })
    const legRow = [uRow('b', true, true, false, lim('b', 5))]
    const legM = runModel(legSt, legRow, { active: 'b', selected: 'b', live: 'a' }, sA, false)
    expect([legM.accountLabel, legM.cardProvider]).toEqual(['a@e.com', sA])
  })

  it('guards unowned verification Retry on Settings and Chat while preserving owned, Add, and legacy retries', async () => {
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'verify-host' }
    M.list.current = mkState([acc('b', true)], 'b')
    let seq = 0
    M.signIn.mockImplementation((_o, _a, p) => {
      const flowId = `f-${++seq}`
      const flow = { flowId, phase: 'starting', intent: p.intent }
      return Promise.resolve({
        result: { flowId, status: { revision: seq * 2, auth: 'signedOut', flow } },
        _meta: { runtimeId: 'rt-v' }
      })
    })
    const ctrl: { current: SignInCtrl | null } = { current: null }
    function Harness({ target, prof = true }: { target: RuntimeClientTarget; prof?: boolean }) {
      const view = useAntigravityChatSignIn(target)
      const opts = { owner: target, disabled: false, profileMode: prof }
      const s = useAntigravityChatSignInControls(opts)
      ctrl.current = s
      const st = { prompt: 'failed' as const, view, agent: 'antigravity' as const, host: target }
      return (
        <>
          <AntigravityAccountSignIn signIn={s} busy={false} profileMode={prof} />
          <NativeChatSignInStrip agentLabel="Antigravity" state={st} />
        </>
      )
    }
    const emit = (k: string, revision: number, flow: Record<string, unknown> | null) =>
      act(() => M.streams.get(k)?.onEvent({ runtimeId: 'rt-v', revision, auth: 'signedOut', flow }))
    const url = 'https://accounts.google.com/v3/signin/confirmidentifier'
    const VF0 = { phase: 'failed', error: 'v', verificationRequired: true }
    const vf = (flowId: string | null, intent?: 'signIn' | 'changeAccount') =>
      intent ? { flowId, ...VF0, intent, verificationUrl: url } : { flowId, ...VF0 }
    const tryRaw = () =>
      act(() => (ctrl.current?.startForAccount(false), ctrl.current?.start(), undefined))
    const expectStarts = (n: number, p: Record<string, unknown>) =>
      waitFor(() => {
        expect(M.signIn).toHaveBeenCalledTimes(n)
        expect(M.signIn).toHaveBeenNthCalledWith(n, owner, 'Start', p)
      })
    const retries = () => screen.queryAllByRole('button', { name: 'Sign in again' })
    wrap(<Harness target={owner} />)
    emit('verify-host', 1, null)
    act(() => ctrl.current?.reauthenticate('b'))
    await expectStarts(1, { intent: 'signIn', accountId: 'b' })
    emit('verify-host', 3, vf('f-1', 'signIn'))
    expect(retries()).toHaveLength(2)
    fireEvent.click(retries()[0])
    await expectStarts(2, { intent: 'signIn', accountId: 'b' })
    emit('verify-host', 5, vf('f-2', 'signIn'))
    fireEvent.click(retries()[1])
    await expectStarts(3, { intent: 'signIn', accountId: 'b' })
    act(() => ctrl.current?.startForAccount(true))
    await expectStarts(4, { intent: 'changeAccount' })
    emit('verify-host', 9, vf('f-4', 'changeAccount'))
    fireEvent.click(retries()[0])
    await expectStarts(5, { intent: 'changeAccount' })
    emit('verify-host', 11, vf(null)) // Actual redacted host frame: no intent, no verificationUrl.
    expect(retries()).toHaveLength(0)
    tryRaw()
    expect(M.signIn).toHaveBeenCalledTimes(5)
    cleanup()

    const reloaded: RuntimeClientTarget = { kind: 'environment', environmentId: 'reload-host' }
    wrap(<Harness target={reloaded} />)
    emit('reload-host', 1, vf('f-old', 'signIn'))
    expect(retries()).toHaveLength(0)
    tryRaw()
    expect(M.signIn).toHaveBeenCalledTimes(5)
    cleanup()

    M.list.current = mkState([acc('b')], 'b', { activeAccountId: 'b', profileAccounts: undefined })
    wrap(<Harness target={reloaded} prof={false} />)
    expect(retries()).toHaveLength(2)
  })

  it('shows row-scoped Select error, keeps System default escape in Settings & chat, and enforces legacy/profile parity', async () => {
    const st = mkState([acc('a'), acc('b')], 'a', { agyInstalled: true })
    M.list.current = st
    const msg = 'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
    M.select.mockRejectedValueOnce(new Error(msg))
    M.select.mockResolvedValueOnce({ ...st, selectedAccountId: null })
    const p1 = { owner: LOCAL, accountSwitchingEnabled: true, reorderEnabled: false }
    const p2 = { target: { runtime: 'host' as const }, label: 'Mac', renameHostLabel: null }
    wrap(<AntigravityAccountsSection {...p1} {...p2} />)
    click(/Switch · Antigravity · b@e.com/)
    await waitFor(() => expect(screen.getByText(msg)).toBeTruthy())
    click(/Switch · Antigravity · System default/)
    const check = () =>
      expect(M.select).toHaveBeenLastCalledWith(LOCAL, p2.target, null, expect.anything())
    await waitFor(check)
    expect(screen.queryByText(msg)).toBeNull()
    cleanup()

    const cases: [string | null, string][] = [
      ['a', 'Switch account'],
      [null, 'Add account…']
    ]
    for (const [sel, name] of cases) {
      M.list.current = mkState([acc('a', true)], sel)
      wrap(<AntigravityChatSwitcherMenu chatAction={{ target: LOCAL, canSwitch: okT }} />)
      expect(btn(name)).toBeTruthy()
      cleanup()
    }

    const c1 = { email: 'alex@e.com', subject: 'alex', authMethod: 'oauth-personal' }
    const cur = { ...c1, identityKnown: true, expiredAt: 1000, cannotRefresh: true as const }
    const legOpt = { activeAccountId: 'alex', profileAccounts: undefined, currentAccount: cur }
    const legacy = mkState([acc('alex')], 'alex', legOpt)
    const base = { error: null, busy: false, windowsHost: false, run: noop }
    const renderRows = (state: AgyState, signIn = stubSignIn()) => {
      const p = { ...base, state, view: agyAccountView(state), signIn }
      return wrap(<AntigravityAgyAccountRows {...p} />)
    }
    renderRows(legacy, stubSignIn({ ownFlow: true, signingIn: true, signInDisabled: false }))
    const lb = btn('Sign in again')
    expect([lb.getAttribute('data-size'), lb.hasAttribute('disabled')]).toEqual(['xs', false])
    cleanup()
    const profSt = mkState([acc('alex', true), acc('taylor', true)], 'alex')
    renderRows(profSt, stubSignIn({ ownFlow: true, signingIn: true }))
    for (const id of ['alex', 'taylor']) {
      const b = btn(`Sign in again · Antigravity · ${id}@e.com`)
      expect([b.getAttribute('data-size'), b.hasAttribute('disabled')]).toEqual(['toolbar', true])
    }
  })
})
