import { describe, expect, it } from 'vitest'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as dE from '../../../shared/agent-accounts/next-account-in-order'
import * as fbCd from '../../../shared/settings/account-fallback-cooldowns'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS as SYS } from '../../../shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations as idxObs } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits as R } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { accountHoldVerdict as holdV } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import { UsageLimitRelaunchedCuts } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { applyAutomaticAccountSwitchSettingsUpdate as applyUpd } from '../../persistence/applying-settings/automatic-account-switch-settings-update'
import * as recF from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { offHostLimitRecorder as offRec } from '../../runtime/terminal/recovery/terminal-usage-limit-cooldown'
const [NOW, H, STALE, AT] = [1_800_000_000_000, 3_600_000, 30 * 60_000, 1_799_999_999_000]
const [t1, t2, t3, t4, U] = [NOW + H, NOW + 2 * H, NOW + 3 * H, NOW + 4 * H, undefined]
const [SAT, CL, CX, AG] = [NOW - STALE - 60_000, 'claude', 'codex', 'antigravity'] as const
const m = (id: string) => ({ kind: 'managed' as const, id })
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const w = (usedPercent: number, resetsAt: number | null) =>
  ({ usedPercent, windowMinutes: 300, resetsAt, resetDescription: null }) as const
const bW = { session: w(20, t1), weekly: w(20, NOW + 24 * H), updatedAt: AT }
const rdg = (provider: R['provider'], x: Partial<R> = {}) =>
  ({ provider, ...bW, error: null, status: 'ok', ...x }) as const
const ra = (accountId: string | null) => ({ accountId, runtime: 'host' as const, wslDistro: null })
const tag = (r: R, id: string | null) => ({ ...r, usageMetadata: { readingAccount: ra(id) } })
const row = (id: string, r: R) => ({ accountId: id, rateLimits: tag(r, id) })
const { encodeAccountCooldownKey: enc, decodeAccountCooldownKey: dec } = codec
const { deriveAccountQuotaDemand: dOf, evaluatePayerDemand: evalD, payerCooldownUntil: cdU } = dE
describe('account cooldown codec and demand evaluator', () => {
  it('verifies codec, Fable/ordinary, fallbacks, holds, stale, codex & fixes', async () => {
    const [sys, boot] = [{ kind: 'system' as const }, 'auth:oauth-business:boot:abc']
    const [nil, emp] = [() => null, () => ({})]
    for (const id of ['a:gemini', 'v1:m:b:c.5h', '漢'.repeat(256), '😀'.repeat(128)]) {
      eq(dec(AG, enc(AG, m(id), 'a.all') ?? ''), { payer: m(id), bucket: 'a.all', legacy: false })
    }
    const a1 = agyCooldownUntil({ 'a1:gemini': t1 }, 'a1', 'gemini', NOW)
    const ag = [agyCooldownKey('auth:oauth-business:a1', '3p'), a1, dec(AG, 'acct:gemini')?.bucket]
    const lg = [dec(AG, 'acct:custom')?.bucket, dec(AG, boot)?.payer, dec(CL, SYS.claude)?.payer]
    const b1 = ['v1:m:a:bad', 'v1:m:%E0%A4%A:all'].map((k) => dec(CL, k))
    const b2 = [dec(CX, 'v1:m:a:x.w.0'), dec(AG, 'v1:m:a:a.GEMINI'), enc(CL, m('\uD800'), 'all')]
    const bad = [...b1, ...b2, enc(CL, m('x'.repeat(300)), 'all')].filter(Boolean)
    const hP = codec.hostCooldownPayer(CL, 'a1', true)
    const c0e = ['v1:s:c.5h', 'c.5h', sys, 'v1:m:a1:a.3p', t1, 'a.gemini', 'all', m(boot), sys, []]
    eq([enc(CL, sys, 'c.5h'), dec(CL, 'v1:s:c.5h')?.bucket, hP, ...ag, ...lg, bad], c0e)
    const dC = (model?: string, group?: string) => dOf({ provider: CL, model, group })
    const [f, o, u] = [dC('claude-fable-4'), dC('opusplan'), dC(U, 'unknown')]
    const [kf, ko, ka] = ['v1:m:a1:c.fableWeekly', 'v1:m:a1:c.ordinaryWeekly', 'v1:m:a1:all']
    const [k5, k7] = ['v1:m:a1:c.5h', 'v1:m:a1:c.7d']
    const c2 = (d: typeof f, k: string, t = t1) => cdU(CL, [m('a1')], d, { [k]: t }, NOW)
    const fs = rdg(CL, { fableWeekly: w(100, t3), updatedAt: NOW })
    const ev = (d: typeof f, r: R | null, x = {}) => evalD(d, r, NOW, { staleMs: STALE, ...x })
    const s0 = [f.scope, o.scope, dC('claude-sonnet-4-6').scope, u.scope, c2(f, kf), c2(o, kf)]
    const s1 = [c2(o, ko), c2(f, ko), c2(f, k5, t2), c2(o, k5, t2), ev(f, fs).status]
    const nS = rdg(CL, { session: w(100, null), fableWeekly: w(20, t1) })
    const sE = ['fable', 'ordinary', 'ordinary', 'unknown', t1, U, t1, U, t2, t2, 'spent']
    eq([...s0, ...s1, ev(o, fs).status, ev(u, rdg(CL)).status], [...sE, 'room', 'unknown'])
    const cl = { [kf]: t1, [ko]: t1, [ka]: t1, [k5]: t1 }
    const fbS = { accountCooldowns: { claude: cl }, accountFallbackCooldowns: { claude: cl } }
    const mkO = (x: Partial<R> = {}, p: R['provider'] = CL) => idxObs(null, [row('a1', rdg(p, x))])
    const hC = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/c' }
    const la = { route: 'managed' as const, accountId: 'a1', fence: 1, accountHome: hC }
    const [loc, hRec] = [{ wslDistro: null }, recF.createHostAccountRecovery(() => fbS, emp)]
    let stT: typeof fbS = fbS
    const setSt = (p: object) => (stT = { ...stT, ...p })
    const recD = recF.createAccountRecoveryDeps(() => stT, nil, setSt)
    const runT = (model: string) => {
      const r = { provider: CL, launchedAccount: la, location: loc, options: { model } }
      return ((stT = fbS), recD.noteTurnSucceeded(r, NOW), stT.accountCooldowns.claude)
    }
    const cR = (x: ReturnType<typeof mkO>, on?: (k: string, at: number) => void) =>
      fbCd.clearFallbackCooldownsAfterReadings(fbS, CL, x, NOW, on)?.accountCooldowns?.claude
    const rC = fbCd.createProviderRecoveryCheck(CL, U, NOW, (k, s, n) =>
      hRec.hasRecoveredAfter(CL, k, s, n)
    )
    const hold = switchTargetHold(CL, () => ({ accountCooldowns: { claude: { [kf]: t1 } } }), nil)
    const cOut = [runT('claude-sonnet-4-6'), runT('claude-fable-4'), cR(mkO())]
    const cExp = [{ [kf]: t1 }, { [ko]: t1 }, { [kf]: t1, [ko]: t1 }, { [ko]: t1 }, false]
    eq([...cOut, cR(mkO({ fableWeekly: w(20, t1) })), dE.demandReadingShowsRoom(nS, f, NOW)], cExp)
    const s5O = mkO({ session: w(20, t1), weekly: w(100, t3), updatedAt: NOW })
    const s5C = cR(s5O, (k, at) => hRec.options.noteRecovered(CL, k, at))
    const hOut = [s5C, rC(k5, NOW - H), rC(kf, NOW - H), rC(k7, NOW - H)]
    const hExp = [{ [kf]: t1, [ko]: t1, [ka]: t1 }, true, false, false, U, t1]
    eq([...hOut, hold('a1', 'opusplan', NOW), hold('a1', 'claude-fable-4', NOW)], hExp)
    let curR: R = fs
    const cut = { turnItemId: 't1', resetsAt: t2, turnEndedAt: AT }
    const sc = { scope: 's', account: { key: 'a1', read: () => curR, refresh: () => false } }
    const bV = { cut, movedCut: true, awaitingRoom: false, relaunched: false, scope: sc, now: NOW }
    const [hV, mH, rlC] = [{ cut: 't1' }, { cut: 't1' }, new UsageLimitRelaunchedCuts()]
    const hv = (demand: typeof f) => holdV({ ...bV, hold: hV, demand, roomAt: () => U }).resetsAt
    const mRm = (a?: string, r?: R | null, d?: typeof f) => rlC.roomAt('m', 't1', a, r, NOW, d)
    const mO = { ...bV, relaunched: true, hold: mH, demand: f, roomAt: mRm }
    const mV = (u: number, at: number) => (
      (curR = rdg(CL, { fableWeekly: w(u, t3), updatedAt: at })),
      holdV(mO).resetsAt
    )
    rlC.note('m', 't1', hC, 2, AT, AT - 1)
    const rO = [mV(100, NOW - 100), mV(20, NOW - 500), mV(20, NOW), (curR = fs) && hv(f), hv(o)]
    eq([...rO, mRm('a1', fs, f), mRm('a1', fs, o)], [t3, t3, NOW, t3, NOW, U, NOW])
    const cd = codec.indexProviderCooldowns(CL, { 'v1:m:a:c.5h': t1, 'v1:m:a:c.fableWeekly': t4 })
    const v1 = ev(f, null, { payers: [m('a')], cd })
    const v2 = ev(f, rdg(CL, { session: w(100, null) }), { payers: [m('b')], cd })
    const stale = rdg(CL, { updatedAt: SAT, session: w(100, t1) })
    const sAt = (at: number) => ev(f, stale, { auth: { lastAuthenticatedAt: at } }).status
    const [cG, fb] = [{ turnEndedAt: NOW - 5_000 }, NOW - 5_000 + fbCd.DEFAULT_ACCOUNT_COOLDOWN_MS]
    const saved = structuredClone(codec.cooldownUpdatesFromCut(CL, m('a'), cG, NOW).guessed)
    const pr = codec.prunePayerCooldowns(CL, { a1: t1, [k5]: t2, 'v1:s:c.5h': t3 }, [m('a1')])
    const nl = rdg(AG, { buckets: [{ ...w(100, t1), name: 'Misc' }] })
    const r1 = [v1.freesAt, v2.freesAt, dE.earliestViablePayerResetAt([v2, v1], NOW), sAt(SAT - 1)]
    const r2 = [sAt(SAT + 1), codec.effectiveCutCooldownResetAt(cG, NOW), pr]
    const r3 = [cdU(CL, [m('a')], f, saved, NOW), ev({ provider: AG, scope: '3p' }, nl).status]
    const rE = [t4, null, t4, 'spent', 'unknown', fb, { 'v1:s:c.5h': t3 }, fb, 'unknown']
    eq([...r1, ...r2, ...r3], rE)
    const c0 = { id: 'c1', managedAuthPath: '/c', authMethod: 'subscription-oauth' as const }
    const c1t = { ...c0, createdAt: 0, updatedAt: 0, lastAuthenticatedAt: NOW - H }
    const mkC = (email: string, organizationUuid?: string) => ({ ...c1t, email, organizationUuid })
    const [a0, aL] = [mkC('Alice@e.test'), mkC('alice@e.test', 'o1')]
    const [aO2, aB] = [mkC('alice@e.test', 'o2'), mkC('bob@e.test', 'o2')]
    const cK = { claude: { 'v1:m:c1:all': t1 } }
    type GS = Parameters<typeof applyUpd>[0]
    const g0 = { accountCooldowns: cK, accountFallbackCooldowns: cK }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture fields
    const curGS = { ...g0, claudeManagedAccounts: [a0] } as unknown as GS
    const runU = (c: typeof a0, n: typeof a0, x: Partial<GS> = { claudeManagedAccounts: [n] }) => (
      (curGS.claudeManagedAccounts = [c]),
      applyUpd(curGS, x, x),
      x
    )
    const [uL, uO2, uB] = [runU(a0, aL), runU(aL, aO2), runU(a0, aB)]
    const uO = [uL.accountCooldowns, uL.accountFallbackCooldowns, uO2.accountCooldowns?.claude]
    const uE = [uB.accountCooldowns?.claude, uB.accountFallbackCooldowns?.claude]
    eq([...uO, ...uE], [U, U, {}, {}, {}])
    const w0 = { provider: CX, scope: 'window' as const, resetsAt: t1 }
    const bC = { provider: CX, scope: 'credits' as const }
    const w1 = { ...w0, minutes: 525_601 }
    const uK = (bs: (typeof w1 | (typeof bC & { resetsAt?: number }))[]) => {
      const x = codec.cooldownUpdatesFromCut(CX, m('a1'), { turnEndedAt: AT, blockers: bs }, NOW)
      return [x.explicit, Object.keys(x.guessed)]
    }
    const u2 = [...uK([w1, bC]), ...uK([w1, { ...bC, resetsAt: t2 }])]
    eq(u2, [{}, ['v1:m:a1:all'], { 'v1:m:a1:all': t2 }, []])
    eq(uK([{ ...w0, minutes: 300 }, bC]), [{ 'v1:m:a1:x.w.300': t1 }, ['v1:m:a1:x.credits']])
    const x5 = { codex: { 'v1:m:a1:x.w.300': t1 } }
    const cxF = { accountCooldowns: x5, accountFallbackCooldowns: x5 }
    const onX = (k: string, at: number) => hRec.options.noteRecovered(CX, k, at)
    fbCd.clearFallbackCooldownsAfterReadings(cxF, CX, mkO({ updatedAt: NOW }, CX), NOW, onX)
    let cxSt: Partial<GS> = {}
    const setC = (p: object) => (cxSt = { ...cxSt, ...p })
    const hasC = (k: string, s: number, now: number) => hRec.hasRecoveredAfter(CX, k, s, now)
    const cxRec = offRec(() => ({ getSettings: () => cxSt, updateSettings: setC }), CX, hasC)
    cxRec('a1', t1, NOW, U, { blockers: [bC] }, AT)
    const a5 = Object.keys(cxSt.accountCooldowns?.codex ?? {})
    cxSt = {}
    const cD = recF.createAccountRecoveryDeps(() => cxSt, nil, setC, hRec.options)
    cD.noteTurnSucceeded({ provider: CX, launchedAccount: la, location: loc }, NOW)
    cxRec('a1', t1, NOW, U, { blockers: [bC] }, AT)
    eq([a5, cxSt.accountCooldowns], [['v1:m:a1:x.credits'], U])
  })
})

describe.each([CL, CX])('%s recovery across a reset', (provider) => {
  const demand = dOf({ provider })
  const observations = (percent: number, weekly: R['weekly']) =>
    idxObs(null, [row('a', rdg(provider, { session: w(percent, NOW), weekly }))])

  it('keeps an unknown hold on elapsed evidence and releases on a current partial reading even for unknown scope', () => {
    const hold = { cut: 'c' }
    const verdict = (reading: R) =>
      holdV({
        hold,
        demand: { provider, scope: 'unknown' },
        now: NOW + 15000,
        cut: { turnItemId: 'c', resetsAt: NOW - 60000, turnEndedAt: NOW - 90000 },
        movedCut: false,
        awaitingRoom: false,
        relaunched: false,
        roomAt: () => undefined,
        scope: { scope: 's', account: { key: 'a', read: () => reading, refresh: () => false } }
      })
    expect(
      verdict(rdg(provider, { updatedAt: AT - 1, session: null, weekly: w(100, null) }))
        .unknownReset
    ).toBe(true)
    expect(verdict(rdg(provider, { session: w(100, NOW), weekly: null })).unknownReset).toBe(true)
    expect(verdict(rdg(provider, { session: null, weekly: w(35, t1) })).unknownReset).toBe(false)
  })

  it('records an off-host cut decided just before the session reset', () => {
    const obs = observations(100, w(35, t1))
    let state: Parameters<typeof fbCd.activeCooldownKeys>[0] = {}
    const record = offRec(
      () => ({
        getSettings: () => state,
        updateSettings: (patch) => {
          state = patch
        }
      }),
      provider,
      (key, since, now) => fbCd.roomReadingAt(obs, provider, key, since, now) !== undefined
    )
    record('a', t4, NOW, undefined, {}, NOW - H)
    expect(state.accountCooldowns).toBeUndefined()
    record('a', t4, NOW - 1, undefined, {}, NOW - H)
    expect(state.accountCooldowns?.[provider]).toEqual({ 'v1:m:a:all': t4 })
  })

  it('rechecks cached fallback holds when the same observation crosses a reset', () => {
    const cd = { [provider]: { 'v1:m:a:all': t4 } }
    const settings = { accountCooldowns: cd, accountFallbackCooldowns: cd }
    const service = {
      cachedAccountUsage: () => observations(100, w(35, t1)),
      cachedUsageRevision: () => 1,
      cachedAntigravityAccounts: () => []
    }
    const target = switchTargetHold(
      provider,
      () => settings,
      () => service
    )
    expect(target('a', demand, NOW - 1)).toBe(t4)
    expect(target('a', demand, NOW)).toBeUndefined()
    expect(target('a', demand, t1)).toBe(t4)
    service.cachedAccountUsage = () => observations(20, null)
    service.cachedUsageRevision = () => 2
    expect(target('a', demand, NOW - 1)).toBeUndefined()
    expect(target('a', demand, NOW)).toBe(t4)
  })
})

describe('early-reset provider-dated cooldown derivation', () => {
  const DAY = 24 * H
  const MIN = 60_000
  const wk = (usedPercent: number, resetsAt: number | null) =>
    ({ usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null }) as const
  const cases: {
    name: string
    provider: 'claude' | 'codex'
    key: string
    until: number
    reading: Partial<R>
    fallback?: boolean
    kept: boolean
  }[] = [
    {
      name: 'named Codex weekly mark ignored on later cycle with room',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: { session: w(0, NOW + 5 * H), weekly: wk(8, NOW + 6 * DAY), updatedAt: NOW - H },
      kept: false
    },
    {
      name: 'named Claude weekly mark ignored on later cycle with room',
      provider: CL,
      key: 'v1:m:acct-a:c.7d',
      until: NOW + 2 * DAY,
      reading: { session: w(10, NOW + 4 * H), weekly: wk(15, NOW + 6 * DAY), updatedAt: NOW - H },
      kept: false
    },
    {
      name: 'Codex all mark ignored when plausible weekly window renewed',
      provider: CX,
      key: 'v1:m:acct-a:all',
      until: NOW + 5 * DAY,
      reading: { session: w(10, NOW + 3 * H), weekly: wk(12, NOW + 7 * DAY), updatedAt: NOW },
      kept: false
    },
    {
      name: 'Codex bare-ID mark ignored when plausible weekly window renewed',
      provider: CX,
      key: 'acct-a',
      until: NOW + 5 * DAY,
      reading: { session: w(10, NOW + 3 * H), weekly: wk(12, NOW + 7 * DAY), updatedAt: NOW },
      kept: false
    },
    {
      name: 'Claude unnamed all mark stays blocking',
      provider: CL,
      key: 'v1:m:acct-a:all',
      until: NOW + 5 * DAY,
      reading: { session: w(0, NOW + 5 * H), weekly: wk(0, NOW + 7 * DAY), updatedAt: NOW },
      kept: true
    },
    {
      name: 'unused 0% account whose window end moves with reading time heals',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: { session: w(0, NOW + 5 * H), weekly: wk(0, NOW + 7 * DAY), updatedAt: NOW },
      kept: false
    },
    {
      name: 'lagging 98% reading with the same reset date keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: { session: w(10, NOW + 4 * H), weekly: wk(98, NOW + 2 * DAY), updatedAt: NOW },
      kept: true
    },
    {
      name: 'lagging 98% reading at exact 10-minute margin keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: {
        session: w(10, NOW + 4 * H),
        weekly: wk(98, NOW + 2 * DAY + 10 * MIN),
        updatedAt: NOW
      },
      kept: true
    },
    {
      name: '5-hour Codex all mark beside a healthy week keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:all',
      until: NOW + 3 * H,
      reading: { session: w(100, NOW + 3 * H), weekly: wk(10, NOW + 5 * DAY), updatedAt: NOW },
      kept: true
    },
    {
      name: '5-hour Codex all mark beside a full week keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:all',
      until: NOW + 3 * H,
      reading: { session: w(0, NOW + 5 * H), weekly: wk(100, NOW + 5 * DAY), updatedAt: NOW },
      kept: true
    },
    {
      name: 'pre-limit reading taken 25m before 5h hit keeps text-only all mark blocking',
      provider: CX,
      key: 'v1:m:acct-a:all',
      until: NOW + 290 * MIN,
      reading: {
        session: w(0, NOW + 275 * MIN),
        weekly: wk(8, NOW + 6 * DAY),
        updatedAt: NOW - 25 * MIN
      },
      kept: true
    },
    {
      name: 'wrong model: Claude ordinaryWeekly mark has no meter and keeps blocking',
      provider: CL,
      key: 'v1:m:acct-a:c.ordinaryWeekly',
      until: NOW + 2 * DAY,
      reading: {
        session: w(0, NOW + 5 * H),
        weekly: wk(0, NOW + 7 * DAY),
        fableWeekly: wk(0, NOW + 7 * DAY),
        updatedAt: NOW
      },
      kept: true
    },
    {
      name: 'wrong model: Claude fableWeekly mark keeps blocking when only weekly renewed',
      provider: CL,
      key: 'v1:m:acct-a:c.fableWeekly',
      until: NOW + 2 * DAY,
      reading: {
        session: w(0, NOW + 5 * H),
        weekly: wk(0, NOW + 7 * DAY),
        fableWeekly: wk(100, NOW + 2 * DAY),
        updatedAt: NOW
      },
      kept: true
    },
    {
      name: 'credit mark keeps blocking despite renewed weekly reading',
      provider: CX,
      key: 'v1:m:acct-a:x.credits',
      until: NOW + 2 * DAY,
      reading: { session: w(0, NOW + 5 * H), weekly: wk(0, NOW + 7 * DAY), updatedAt: NOW },
      kept: true
    },
    {
      name: 'failed reading keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: {
        status: 'error',
        error: 'network',
        session: w(0, NOW + 5 * H),
        weekly: wk(0, NOW + 7 * DAY),
        updatedAt: NOW
      },
      kept: true
    },
    {
      name: 'live-session reading keeps blocking',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 2 * DAY,
      reading: {
        session: w(0, NOW + 5 * H),
        weekly: wk(0, NOW + 7 * DAY),
        updatedAt: NOW,
        usageMetadata: { source: 'live-session', readingAccount: ra('acct-a') }
      },
      kept: true
    },
    {
      name: 'guessed mark keeps today behavior when reading predates hit',
      provider: CX,
      key: 'v1:m:acct-a:x.w.10080',
      until: NOW + 4 * H,
      reading: {
        session: w(0, NOW + 5 * H),
        weekly: wk(0, NOW + 7 * DAY),
        updatedAt: NOW - 2 * H
      },
      fallback: true,
      kept: true
    }
  ]

  it.each(cases)('$name', ({ provider, key, until, reading, fallback, kept }) => {
    const base = rdg(provider, reading)
    const stamped: R = {
      ...base,
      usageMetadata: { readingAccount: ra('acct-a'), ...reading.usageMetadata }
    }
    const obs = idxObs(null, [{ accountId: 'acct-a', rateLimits: stamped }])
    const saved = { [key]: until }
    const settings = {
      accountCooldowns: { [provider]: saved },
      ...(fallback ? { accountFallbackCooldowns: { [provider]: { [key]: until } } } : {})
    }
    const eff = fbCd.effectiveProviderCooldowns(settings, provider, obs, NOW)
    expect(fbCd.activeCooldownKeys(settings, provider, obs, NOW)).toEqual(kept ? [key] : [])
    expect(Boolean(eff?.[key])).toBe(kept)
    // Derive only: saved marks are never deleted or mutated.
    expect(settings.accountCooldowns[provider]).toEqual({ [key]: until })
  })

  it('ignores a prebuilt usage index from another service or revision', () => {
    const key = 'v1:m:acct-a:x.w.10080'
    const settings = { accountCooldowns: { codex: { [key]: NOW + 2 * DAY } } }
    const mkObs = (resetsAt: number) =>
      idxObs(null, [
        {
          accountId: 'acct-a',
          rateLimits: {
            ...rdg(CX, { session: w(0, NOW + 4 * H), weekly: wk(8, resetsAt), updatedAt: NOW }),
            usageMetadata: { readingAccount: ra('acct-a') }
          }
        }
      ])
    const renewed = mkObs(NOW + 6 * DAY)
    const unrenewed = mkObs(NOW + 2 * DAY)
    const svc = { cachedAccountUsage: () => renewed, cachedUsageRevision: () => 2 }
    const other = { cachedAccountUsage: () => unrenewed, cachedUsageRevision: () => 2 }
    // Wrong service and stale revision are ignored rather than poisoning the shared result for svc@2.
    expect(
      fbCd.effectiveProviderCooldowns(settings, CX, svc, NOW, {
        service: other,
        revision: 2,
        observations: unrenewed
      })
    ).toEqual({})
    const svc2 = { cachedAccountUsage: () => renewed, cachedUsageRevision: () => 2 }
    expect(
      fbCd.effectiveProviderCooldowns(settings, CX, svc2, NOW, {
        service: svc2,
        revision: 1,
        observations: unrenewed
      })
    ).toEqual({})
  })
})
