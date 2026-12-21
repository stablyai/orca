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
  useAntigravityChatSignInControls,
  type AntigravityChatSignInControls as SignInCtrl
} from '../../../provider-accounts/use-antigravity-chat-sign-in'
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
    const apply = (n: AgyState) => void (M.list.current = n)
    return {
      ...M.list0,
      state: s,
      activeAccountId: s?.activeAccountId ?? null,
      selectedAccountId: s?.selectedAccountId ?? null,
      apply
    }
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
const mkState = (
  accounts: AgyState['accounts'],
  selectedAccountId: string | null,
  x?: Partial<AgyState>
): AgyState => ({ ...ST0, accounts, selectedAccountId, ...x })
const W = { usedPercent: 22, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
const L0 = { provider: 'antigravity' as const, session: null, updatedAt: 1000, error: null }
const M0 = { source: 'cli' as const, attemptedSources: ['cli' as const] }
const lim = (id?: string | null, credits = 0, billed = false): Limits => ({
  ...L0,
  weekly: billed ? null : W,
  buckets: billed ? [] : [{ name: 'G', group: 'G', ...W }],
  status: billed ? 'unavailable' : 'ok',
  rateLimitResetCredits: credits ? { availableCount: credits, nextExpiresAt: null } : undefined,
  usageMetadata:
    id === undefined
      ? undefined
      : {
          ...M0,
          account: { id, email: id ? em(id) : null },
          ...(billed ? { chatBilledMethod: 'gemini-api-key' as const } : {})
        }
})
const U0 = { rateLimits: null }
const uRow = (id: string, active: boolean, selected: boolean, r = false): AgyUsage => ({
  ...U0,
  accountId: id,
  email: em(id),
  active,
  selected,
  needsReauth: r
})
const C0 = { canCopy: false, copyText: okT, status: 'idle' as const, feedbackId: undefined }
const F1 = { flow: null, known: true, auth: 'signedOut' as const, signingIn: false }
const F2 = { ownFlow: false, url: null, line: null, verification: null, targetAccountId: null }
const F3 = { requestError: null, alert: null, action: 'signIn' as const, pending: false }
const F4 = { copy: C0, copyLabel: 'Copy', signInDisabled: false, recoveryDisabled: false }
const F5 = { startForAccount: noop, start: noop, addAccount: noop, reauthenticate: noop }
const F6 = { cancel: noop, dismissError: noop, send: noop }
const F0: SignInCtrl = { ...F1, ...F2, ...F3, ...F4, ...F5, ...F6 }
const stubSignIn = (o?: Partial<SignInCtrl>): SignInCtrl => ({ ...F0, ...o })
const wrap = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>)
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(btn(name))
const FLAGS = { profileMode: true, readOnlySystemDefault: false, launchesUse: null }
const runModel = (
  st: AgyState | null,
  s: AgyUsage[],
  selected: string | null,
  live: string | null,
  p: Limits
) => buildAntigravitySwitcherModel(st, s, { active: null, selected, live }, p, FLAGS, translate)
const OU = { accounts: null, remoteOwner: null, refreshRemote: null }

describe('Antigravity profile UI cutover invariants', () => {
  it('fails closed for targeted remote Start without signInIntent while keeping untargeted fallback', async () => {
    const { callAntigravityChatSignIn } =
      await import('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client')
    const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'old-remote' }
    const caps = { capabilities: [ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY] }
    M.rpcResp.mockImplementation((_o, _m, _p, opts) =>
      Promise.resolve({
        result: { resolved: opts?.paramsForStatus?.(caps) },
        _meta: { runtimeId: 'rt' }
      })
    )
    const bad = callAntigravityChatSignIn(remote, 'Start', { intent: 'signIn', accountId: 'b' })
    await expect(bad).rejects.toThrow(/specific Antigravity account/i)
    const fb = await callAntigravityChatSignIn<{ resolved: unknown }>(remote, 'Start', {
      intent: 'signIn'
    })
    expect(fb.result.resolved).toBeUndefined()
  })

  it('bounds closed-submenu visits, groups Signed out, and suppresses mismatched card meters/credits', () => {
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
        antigravity: lim(`a-${n - 1}`),
        ownerUsage
      }
      wrap(
        <DropdownMenu open>
          <DropdownMenuContent>
            <AntigravitySwitcherMenu {...mp} />
          </DropdownMenuContent>
        </DropdownMenu>
      )
      expect(visits).toBe(0)
      cleanup()
    }
    const fb = runModel(
      null,
      [uRow('a', false, true, true), uRow('b', false, false)],
      'a',
      null,
      lim(null)
    )
    expect([fb.rows.map((r) => r.id), fb.firstSignedOut]).toEqual([[null, 'b', 'a'], 2])

    const stB = mkState([acc('a'), acc('b')], 'b')
    const sA = lim('a', 2)
    for (const [m, label] of [
      [runModel(stB, [], 'b', 'a', sA), 'b@e.com'],
      [runModel(mkState(stB.accounts, null), [], null, 'a', sA), 'System default']
    ] as const) {
      expect([
        m.accountLabel,
        m.cardProvider.buckets,
        m.cardProvider.rateLimitResetCredits
      ]).toEqual([label, [], undefined])
    }
    expect([
      antigravityLiveReadingMatchesAccount(lim(null), 'b'),
      antigravityLiveReadingMatchesAccount(lim(null), null),
      antigravityLiveReadingMatchesAccount(lim(), 'b')
    ]).toEqual([false, true, true])
    const billed = lim('a', 0, true)
    const mBill = runModel(stB, [], 'b', 'a', billed)
    expect([mBill.cardProvider, mBill.accountLabel]).toEqual([billed, 'Gemini API key'])
  })

  it('preserves targetAccountId on verification Retry, keeps Add untargeted, and omits Retry when unowned', async () => {
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'verify-host' }
    M.signIn.mockImplementation((_o, _a, p) => {
      const flow = { flowId: 'f-b', phase: 'starting', intent: p.intent }
      return Promise.resolve({
        result: { flowId: 'f-b', status: { revision: 2, auth: 'signedOut', flow } },
        _meta: { runtimeId: 'rt-v' }
      })
    })
    function Harness() {
      const s = useAntigravityChatSignInControls({ owner, disabled: false })
      return (
        <div>
          <button type="button" onClick={() => s.reauthenticate('b')}>
            Repair
          </button>
          <button type="button" onClick={() => s.startForAccount(true)}>
            Add
          </button>
          <AntigravityAccountSignIn signIn={s} busy={false} profileMode />
        </div>
      )
    }
    wrap(<Harness />)
    const emit = (revision: number, flow: Record<string, unknown> | null) =>
      act(() =>
        M.streams
          .get('verify-host')
          ?.onEvent({ runtimeId: 'rt-v', revision, auth: 'signedOut', flow })
      )
    const V = { phase: 'failed', intent: 'signIn', error: 'v', verificationRequired: true }
    const verify = {
      ...V,
      verificationUrl: 'https://accounts.google.com/v3/signin/confirmidentifier'
    }
    const expectStart = (p: Record<string, unknown>) =>
      waitFor(() => expect(M.signIn).toHaveBeenLastCalledWith(owner, 'Start', p))
    emit(1, null)
    click('Repair')
    await expectStart({ intent: 'signIn', accountId: 'b' })
    emit(3, { flowId: 'f-b', ...verify })
    click('Sign in again')
    await expectStart({ intent: 'signIn', accountId: 'b' })
    click('Add')
    await expectStart({ intent: 'changeAccount' })
    emit(4, { flowId: null, ...verify })
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
  })

  it('shows row-scoped Select error, keeps System default escape in Settings & chat, and enforces row sizes/a11y/disable', async () => {
    const st = mkState([acc('a'), acc('b')], 'a', { agyInstalled: true })
    M.list.current = st
    const msg = 'Update agy to 1.5.16+ to switch accounts (found 1.5.14).'
    M.select
      .mockRejectedValueOnce(new Error(msg))
      .mockResolvedValueOnce({ ...st, selectedAccountId: null })
    const p1 = { owner: LOCAL, accountSwitchingEnabled: true, reorderEnabled: false }
    const p2 = { target: { runtime: 'host' as const }, label: 'Mac', renameHostLabel: null }
    wrap(<AntigravityAccountsSection {...p1} {...p2} />)
    click(/Switch · Antigravity · b@e.com/)
    await waitFor(() => expect(screen.getByText(msg)).toBeTruthy())
    click(/Switch · Antigravity · System default/)
    await waitFor(() =>
      expect(M.select).toHaveBeenLastCalledWith(LOCAL, p2.target, null, expect.anything())
    )
    expect(screen.queryByText(msg)).toBeNull()
    cleanup()

    for (const [sel, name] of [
      ['a', 'Switch account'],
      [null, 'Add account…']
    ] as const) {
      M.list.current = mkState([acc('a', true)], sel)
      wrap(<AntigravityChatSwitcherMenu chatAction={{ target: LOCAL, canSwitch: okT }} />)
      expect(btn(name)).toBeTruthy()
      cleanup()
    }

    const c1 = { email: 'alex@e.com', subject: 'alex', authMethod: 'oauth-personal' }
    const c2 = { identityKnown: true, expiredAt: 1000, cannotRefresh: true as const }
    const legacy = mkState([acc('alex')], 'alex', {
      activeAccountId: 'alex',
      profileAccounts: undefined,
      currentAccount: { ...c1, ...c2 }
    })
    const base = { error: null, busy: false, windowsHost: false, run: noop }
    const renderRows = (state: AgyState, signIn = stubSignIn()) =>
      wrap(
        <AntigravityAgyAccountRows
          {...base}
          state={state}
          view={agyAccountView(state)}
          signIn={signIn}
        />
      )
    renderRows(legacy)
    expect(btn('Sign in again · Antigravity · alex@e.com').getAttribute('data-size')).toBe('xs')
    cleanup()
    renderRows(
      mkState([acc('alex', true), acc('taylor', true)], 'alex'),
      stubSignIn({ ownFlow: true, signingIn: true })
    )
    for (const id of ['alex', 'taylor']) {
      const b = btn(`Sign in again · Antigravity · ${id}@e.com`)
      expect([b.getAttribute('data-size'), b.hasAttribute('disabled')]).toEqual(['toolbar', true])
    }
  })
})
