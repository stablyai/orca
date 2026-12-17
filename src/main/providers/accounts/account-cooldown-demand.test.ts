import { describe, expect, it, vi } from 'vitest'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as dE from '../../../shared/agent-accounts/next-account-in-order'
import * as fbCd from '../../../shared/settings/account-fallback-cooldowns'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS as SYS } from '../../../shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations as idxObs } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits as R } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { isCodexHostAccountBlocked as cxBlk } from '../../codex/history/resume/codex-resume-account-eligibility'
import { accountHoldVerdict as holdV } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import { UsageLimitRelaunchedCuts } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { applyAutomaticAccountSwitchSettingsUpdate as applyUpd } from '../../persistence/applying-settings/automatic-account-switch-settings-update'
import * as recF from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import * as uSrc from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { recordManagedSourceCooldowns as recCd } from './automatic-switch-source-recording'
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
    const [k5, k7, cdF] = ['v1:m:a1:c.5h', 'v1:m:a1:c.7d', { [kf]: t1 }]
    const c2 = (d: typeof f, k: string, t = t1) => cdU(CL, [m('a1')], d, { [k]: t }, NOW)
    const sc0 = [f.scope, o.scope, dC('claude-sonnet-4-6').scope, u.scope]
    const cs = [c2(f, kf), c2(o, kf), c2(o, ko), c2(f, ko), c2(f, k5, t2), c2(o, k5, t2)]
    const fs = rdg(CL, { fableWeekly: w(100, t3), updatedAt: NOW })
    const ev = (d: typeof f, r: R | null, x = {}) => evalD(d, r, NOW, { staleMs: STALE, ...x })
    const nS = rdg(CL, { session: w(100, null), fableWeekly: w(20, t1) })
    const sOut = [ev(f, fs).status, ev(o, fs).status, ev(u, rdg(CL)).status]
    eq([...sc0, ...cs], ['fable', 'ordinary', 'ordinary', 'unknown', t1, U, t1, U, t2, t2])
    eq([...sOut, dE.demandReadingShowsRoom(nS, f)], ['spent', 'room', 'unknown', false])
    const cl = { [kf]: t1, [ko]: t1, [ka]: t1, [k5]: t1 }
    const fbS = { accountCooldowns: { claude: cl }, accountFallbackCooldowns: { claude: cl } }
    const mkO = (x: Partial<R> = {}) => idxObs(null, [row('a1', rdg(CL, x))])
    const c1 = fbCd.clearFallbackCooldownAfterSuccess(fbS, CL, 'a1', NOW)?.accountCooldowns?.claude
    const hC = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/c' }
    const la = { route: 'managed' as const, accountId: 'a1', fence: 1, accountHome: hC }
    const loc = { wslDistro: null }
    let stT: typeof fbS = fbS
    const [gSt, setSt] = [() => stT, (p: object) => (stT = { ...stT, ...p })]
    const recD = recF.createAccountRecoveryDeps(gSt, nil, setSt)
    const runT = (model: string) => {
      const r = { provider: CL, launchedAccount: la, location: loc, options: { model } }
      return ((stT = fbS), recD.noteTurnSucceeded(r, NOW), stT.accountCooldowns.claude)
    }
    const cR = (x: ReturnType<typeof mkO>, on?: (k: string, at: number) => void) =>
      fbCd.clearFallbackCooldownsAfterReadings(fbS, CL, x, on)?.accountCooldowns?.claude
    const hRec = recF.createHostAccountRecovery(() => fbS, emp)
    const s5O = mkO({ session: w(20, t1), weekly: w(100, t3), updatedAt: NOW })
    const rC = fbCd.createProviderRecoveryCheck(CL, U, (k, s) => hRec.hasRecoveredAfter(CL, k, s))
    const hold = switchTargetHold(CL, () => ({ accountCooldowns: { claude: cdF } }), nil)
    const cOut = [c1, runT('claude-sonnet-4-6'), runT('claude-fable-4'), cR(mkO())]
    const cExp = [{ [kf]: t1, [ko]: t1 }, { [kf]: t1 }, { [ko]: t1 }, { [kf]: t1 }, {}]
    eq([...cOut, cR(mkO({ fableWeekly: w(20, t1) }))], cExp)
    const s5C = cR(s5O, (k, at) => hRec.options.noteRecovered(CL, k, at))
    const hOut = [s5C, rC(k5, NOW - H), rC(kf, NOW - H), rC(k7, NOW - H)]
    const hExp = [{ [kf]: t1, [ko]: t1, [ka]: t1 }, true, false, false, U, t1]
    eq([...hOut, hold('a1', 'opusplan', NOW), hold('a1', 'claude-fable-4', NOW)], hExp)
    const cut = { turnItemId: 't1', resetsAt: t2, turnEndedAt: AT }
    const sc = { scope: 's', account: { key: 'a1', read: () => fs, refresh: () => false } }
    const bV = { cut, movedCut: true, awaitingRoom: false, relaunched: false, scope: sc, now: NOW }
    const [hV, rlC] = [{ cut: 't1' }, new UsageLimitRelaunchedCuts()]
    const hv = (demand: typeof f) => holdV({ ...bV, hold: hV, demand, roomAt: () => U }).resetsAt
    const rRm = (d: typeof f) => rlC.roomAt('c', 't1', 'a1', fs, NOW, d)
    const nl = rdg(AG, { buckets: [{ ...w(100, t1), name: 'Misc' }] })
    const rOut = [hv(f), hv(o), (rlC.note('c', 't1', hC, 2, AT, AT - 1), rRm(f)), rRm(o), rRm(f)]
    eq([...rOut, ev({ provider: AG, scope: '3p' }, nl).status], [t3, NOW, U, NOW, U, 'unknown'])
    const cd = codec.indexProviderCooldowns(CL, { 'v1:m:a:c.5h': t1, 'v1:m:a:c.fableWeekly': t4 })
    const v1 = ev(f, null, { payers: [m('a')], cd })
    const v2 = ev(f, rdg(CL, { session: w(100, null) }), { payers: [m('b')], cd })
    const stW = { updatedAt: SAT, session: w(100, t1) }
    const [stale, staleCx] = [rdg(CL, stW), rdg(CX, stW)]
    const sAt = (at: number) => ev(f, stale, { auth: { lastAuthenticatedAt: at } }).status
    const [cG, fb] = [{ turnEndedAt: NOW - 5_000 }, NOW - 5_000 + fbCd.DEFAULT_ACCOUNT_COOLDOWN_MS]
    const saved = structuredClone(codec.cooldownUpdatesFromCut(CL, m('a'), cG, NOW).guessed)
    const r1 = [v1.freesAt, v2.freesAt, dE.earliestViablePayerResetAt([v2, v1], NOW), sAt(SAT - 1)]
    const r2 = [sAt(SAT + 1), codec.effectiveCutCooldownResetAt(cG, NOW)]
    eq([...r1, ...r2, cdU(CL, [m('a')], f, saved, NOW)], [t4, null, t4, 'spent', 'unknown', fb, fb])
    const pr = codec.prunePayerCooldowns(CL, { a1: t1, [k5]: t2, 'v1:s:c.5h': t3 }, [m('a1')])
    const obs = idxObs(tag(staleCx, null), [row('cx-1', staleCx)])
    const cx0 = { id: 'cx-1', email: 'c@e', managedHomePath: '/x', createdAt: 0, updatedAt: NOW }
    const cx = { ...cx0, managedHomeRuntime: 'host' as const, lastAuthenticatedAt: SAT - 1 }
    const blk = (accountId: string | null, codex: Record<string, number>, wO = false) => {
      const settings = { codexManagedAccounts: [cx], accountCooldowns: { codex } }
      return cxBlk({ accountId, settings, observations: wO ? obs : U, now: NOW })
    }
    const [X1, xK] = ['cx-1', 'v1:m:cx-1:x.w.300']
    const bx = [pr, blk(X1, { [xK]: t1 }), blk(null, { 'v1:s:x.w.300': t1 }), blk(X1, { [xK]: 1 })]
    const bExp = [{ 'v1:s:c.5h': t3 }, true, true, false, false, true]
    eq([...bx, blk(null, {}, true), blk(X1, {}, true)], bExp)
    const c0 = { id: 'c1', managedAuthPath: '/c', authMethod: 'subscription-oauth' as const }
    const c1t = { ...c0, createdAt: 0, updatedAt: 0, lastAuthenticatedAt: NOW - H }
    const mkC = (email: string, organizationUuid = 'o1') => ({ ...c1t, email, organizationUuid })
    const [a0, aL, aB] = [mkC('Alice@e.test'), mkC('alice@e.test'), mkC('bob@e.test', 'o2')]
    const cK = { claude: { 'v1:m:c1:all': t1 } }
    type GS = Parameters<typeof applyUpd>[0]
    const stC: Partial<GS> = { automaticAccountSwitching: true, claudeManagedAccounts: [a0] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture fields
    const curGS = { ...stC, accountCooldowns: cK, accountFallbackCooldowns: cK } as unknown as GS
    const mkU = (a: typeof a0): Partial<GS> => ({ claudeManagedAccounts: [a] })
    const [uL, uB] = [mkU(aL), mkU(aB)]
    ;[uL, uB].forEach((x) => applyUpd(curGS, x, x))
    const sp = { kind: 'managed' as const, accountId: 'c1' }
    const cCut = { id: 'ch1', home: hC, sourceProof: sp, cut: { ...cut, chain: 0, fence: 1 } }
    const skipHome = async () => !Object.assign(stC, { claudeManagedAccounts: [aB] })
    const rD = { settings: () => stC, saveState: (x: object) => Object.assign(stC, x), skipHome }
    await recCd(CL, [cCut], 0, NOW, [a0], () => true, rD)
    const uOut = [uL.accountCooldowns, uL.accountFallbackCooldowns, uB.accountCooldowns?.claude]
    eq([...uOut, uB.accountFallbackCooldowns?.claude, stC.accountCooldowns], [U, U, {}, {}, U])
    const agyB = (accountId: string, updatedAt: number, rAt: number) => {
      const buckets = [{ ...w(100, rAt), id: 'gemini-pro', name: 'G', group: 'Gemini' }]
      const rateLimits = rdg(AG, { updatedAt, buckets })
      return { accountId, email: '', active: false, selected: accountId === 'a', rateLimits }
    }
    const agyC = vi.fn(() => [agyB('a', AT, t1), agyB('b', SAT, t1)])
    let curA: Partial<GS> = { automaticAccountSwitching: true }
    const [aOn, rl0] = [curA, { cachedAccountUsage: () => new Map(), cachedUsageRevision: () => 1 }]
    const [getA, rl] = [() => curA, { ...rl0, cachedAntigravityAccounts: agyC }]
    const deps = uSrc.usageLimitAutoContinueSwitchDeps(getA, () => rl)
    const op = { model: 'gemini-2.5-pro' }
    const req = (id?: string) => ({ provider: AG, options: op, launchedAccount: { accountId: id } })
    const eA = (id?: string) => deps.earliestSwitchResetAt(req(id), NOW)
    const e1 = eA()
    curA = { ...aOn, accountCooldowns: { antigravity: { 'v1:m:b:a.gemini': t2 } } }
    const e2 = eA()
    agyC.mockReturnValue([agyB('a', AT, t1), agyB('b', AT, t2)]).mockClear()
    curA = aOn
    eq([e1, e2, eA('auth:oauth-business:a'), eA('a'), agyC.mock.calls.length], [U, t2, t2, t2, 1])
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
  })
})
