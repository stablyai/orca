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
import { applyAutomaticAccountSwitchSettingsUpdate as applyUpd } from '../../persistence/applying-settings/automatic-account-switch-settings-update'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import * as uSrc from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { recordManagedSourceCooldowns as recCd } from './automatic-switch-source-recording'
const [NOW, H, STALE, AT] = [1_800_000_000_000, 3_600_000, 30 * 60_000, 1_799_999_999_000]
const [t1, t2, t3, t4, U] = [NOW + H, NOW + 2 * H, NOW + 3 * H, NOW + 4 * H, undefined]
const [SAT, CL, CX, AG] = [NOW - STALE - 60_000, 'claude', 'codex', 'antigravity'] as const
const m = (id: string) => ({ kind: 'managed' as const, id })
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const win = (usedPercent: number, resetsAt: number | null) =>
  ({ usedPercent, windowMinutes: 300, resetsAt, resetDescription: null }) as const
const bW = { session: win(20, t1), weekly: win(20, NOW + 24 * H), updatedAt: AT }
const rdg = (provider: R['provider'], x: Partial<R> = {}) =>
  ({ provider, ...bW, error: null, status: 'ok', ...x }) as const
const ra = (accountId: string | null) => ({ accountId, runtime: 'host' as const, wslDistro: null })
const tag = (r: R, id: string | null) => ({ ...r, usageMetadata: { readingAccount: ra(id) } })
const { encodeAccountCooldownKey: enc, decodeAccountCooldownKey: dec } = codec
const { deriveAccountQuotaDemand: dOf, evaluatePayerDemand: evalD, payerCooldownUntil: cdU } = dE
describe('account cooldown codec and demand evaluator', () => {
  it('verifies codec, Fable/ordinary, fallbacks, holds, stale, codex & fixes', async () => {
    const [sys, boot] = [{ kind: 'system' as const }, 'auth:oauth-business:boot:abc']
    const hP = codec.hostCooldownPayer(CL, 'a1', true)
    eq([enc(CL, sys, 'c.5h'), dec(CL, 'v1:s:c.5h')?.bucket, hP], ['v1:s:c.5h', 'c.5h', sys])
    for (const id of ['a:gemini', 'v1:m:b:c.5h', '漢'.repeat(256), '😀'.repeat(128)]) {
      eq(dec(AG, enc(AG, m(id), 'a.all') ?? ''), { payer: m(id), bucket: 'a.all', legacy: false })
    }
    const a1 = agyCooldownUntil({ 'a1:gemini': t1 }, 'a1', 'gemini', NOW)
    const ag = [agyCooldownKey('auth:oauth-business:a1', '3p'), a1, dec(AG, 'acct:gemini')?.bucket]
    const lg = [dec(AG, 'acct:custom')?.bucket, dec(AG, boot)?.payer, dec(CL, SYS.claude)?.payer]
    eq([...ag, ...lg], ['v1:m:a1:a.3p', t1, 'a.gemini', 'all', m(boot), sys])
    const b1 = ['v1:m:a:bad', 'v1:m:%E0%A4%A:all'].map((k) => dec(CL, k))
    const b2 = [dec(CX, 'v1:m:a:x.w.0'), dec(AG, 'v1:m:a:a.GEMINI'), enc(CL, m('\uD800'), 'all')]
    eq([...b1, ...b2, enc(CL, m('x'.repeat(300)), 'all')].filter(Boolean), [])
    const dC = (model?: string, group?: string) => dOf({ provider: CL, model, group })
    const [f, o, u] = [dC('claude-fable-4'), dC('opusplan'), dC(U, 'unknown')]
    const [kf, ko, ka] = ['v1:m:a1:c.fableWeekly', 'v1:m:a1:c.ordinaryWeekly', 'v1:m:a1:all']
    const [cdF, cdO, cd5] = [{ [kf]: t1 }, { [ko]: t1 }, { 'v1:m:a1:c.5h': t2 }]
    const cdu = (d: typeof f, c: Record<string, number>) => cdU(CL, [m('a1')], d, c, NOW)
    const [F, O, K] = ['fable', 'ordinary', 'unknown']
    eq([f.scope, o.scope, dC('claude-sonnet-4-6').scope, u.scope], [F, O, O, K])
    const cs = [cdu(f, cdF), cdu(o, cdF), cdu(o, cdO), cdu(f, cdO), cdu(f, cd5), cdu(o, cd5)]
    eq(cs, [t1, U, t1, U, t2, t2])
    const fs = rdg(CL, { fableWeekly: win(100, t3), updatedAt: NOW })
    const ev = (d: typeof f, r: R | null, x = {}) => evalD(d, r, NOW, { staleMs: STALE, ...x })
    const nS = rdg(CL, { session: win(100, null), fableWeekly: win(20, t1) })
    const sOut = [ev(f, fs).status, ev(o, fs).status, ev(u, rdg(CL)).status]
    eq([...sOut, dE.demandReadingShowsRoom(nS, f)], ['spent', 'room', 'unknown', false])
    const cl = { [kf]: t1, [ka]: t1 }
    const fbS = { accountCooldowns: { claude: cl }, accountFallbackCooldowns: { claude: cl } }
    const row = (id: string, r: R) => ({ accountId: id, rateLimits: tag(r, id) })
    const mkO = (x: Partial<R> = {}) => idxObs(null, [row('a1', rdg(CL, x))])
    const oObs = mkO()
    const c1 = fbCd.clearFallbackCooldownAfterSuccess(fbS, CL, 'a1', NOW)?.accountCooldowns?.claude
    const cR = (x: typeof oObs) =>
      fbCd.clearFallbackCooldownsAfterReadings(fbS, CL, x)?.accountCooldowns?.claude
    eq([c1, cR(oObs), cR(mkO({ fableWeekly: win(20, t1) }))], [{ [kf]: t1 }, { [kf]: t1 }, {}])
    const recC = fbCd.createProviderRecoveryCheck(CL, oObs, () => true)
    const gH = () => ({ accountCooldowns: { claude: cdF } })
    const hold = switchTargetHold(CL, gH, () => null)
    const hOut = [recC(kf, NOW - H), recC(ka, NOW - H), hold('a1', 'opusplan', NOW)]
    eq([...hOut, hold('a1', 'claude-fable-4', NOW)], [false, true, U, t1])
    const cut = { turnItemId: 't1', resetsAt: t2, turnEndedAt: AT }
    const sc = { scope: 's', account: { key: 'a1', read: () => fs, refresh: () => false } }
    const hV = { cut: 't1' }
    const bV = { cut, movedCut: true, awaitingRoom: false, relaunched: false, scope: sc, now: NOW }
    const hv = (demand: typeof f) => holdV({ ...bV, hold: hV, demand, roomAt: () => U }).resetsAt
    const nl = rdg(AG, { buckets: [{ ...win(100, t1), name: 'Misc' }] })
    eq([hv(f), hv(o), ev({ provider: AG, scope: '3p' }, nl).status], [t3, NOW, 'unknown'])
    const cd = codec.indexProviderCooldowns(CL, { 'v1:m:a:c.5h': t1, 'v1:m:a:c.fableWeekly': t4 })
    const v1 = ev(f, null, { payers: [m('a')], cd })
    const v2 = ev(f, rdg(CL, { session: win(100, null) }), { payers: [m('b')], cd })
    eq([v1.freesAt, v2.freesAt, dE.earliestViablePayerResetAt([v2, v1], NOW)], [t4, null, t4])
    const staleW = { updatedAt: SAT, session: win(100, t1) }
    const [stale, staleCx] = [rdg(CL, staleW), rdg(CX, staleW)]
    const sAt = (at: number) => ev(f, stale, { auth: { lastAuthenticatedAt: at } }).status
    const [cG, fb] = [{ turnEndedAt: NOW - 5_000 }, NOW - 5_000 + fbCd.DEFAULT_ACCOUNT_COOLDOWN_MS]
    const saved = structuredClone(codec.cooldownUpdatesFromCut(CL, m('a'), cG, NOW).guessed)
    const mix = { a1: t1, 'v1:m:a1:c.5h': t2, 'v1:s:c.5h': t3 }
    const r1 = [sAt(SAT - 1), sAt(SAT + 1), codec.effectiveCutCooldownResetAt(cG, NOW)]
    eq([...r1, cdU(CL, [m('a')], f, saved, NOW)], ['spent', 'unknown', fb, fb])
    eq(codec.prunePayerCooldowns(CL, mix, [m('a1')]), { 'v1:s:c.5h': t3 })
    const obs = idxObs(tag(staleCx, null), [row('cx-1', staleCx)])
    const cx0 = { id: 'cx-1', email: 'c@e', managedHomePath: '/x', createdAt: 0, updatedAt: NOW }
    const cx = { ...cx0, managedHomeRuntime: 'host' as const, lastAuthenticatedAt: SAT - 1 }
    const blk = (accountId: string | null, codex: Record<string, number>, wO = false) => {
      const settings = { codexManagedAccounts: [cx], accountCooldowns: { codex } }
      return cxBlk({ accountId, settings, observations: wO ? obs : U, now: NOW })
    }
    const [X1, xK] = ['cx-1', 'v1:m:cx-1:x.w.300']
    const bx = [blk(X1, { [xK]: t1 }), blk(null, { 'v1:s:x.w.300': t1 }), blk(X1, { [xK]: 1 })]
    eq([...bx, blk(null, {}, true), blk(X1, {}, true)], [true, true, false, false, true])
    const c0 = { id: 'c1', managedAuthPath: '/c', authMethod: 'subscription-oauth' as const }
    const c1t = { ...c0, createdAt: 0, updatedAt: 0, lastAuthenticatedAt: NOW - H }
    const mkC = (email: string, organizationUuid = 'o1') => ({ ...c1t, email, organizationUuid })
    const [a0, aL, aB] = [mkC('Alice@e.test'), mkC('alice@e.test'), mkC('bob@e.test', 'o2')]
    const cK = { claude: { 'v1:m:c1:all': t1 } }
    type GS = Parameters<typeof applyUpd>[0]
    const stC: Partial<GS> = { automaticAccountSwitching: true, claudeManagedAccounts: [a0] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture fields
    const curGS = { ...stC, accountCooldowns: cK, accountFallbackCooldowns: cK } as unknown as GS
    const uL: Partial<GS> = { claudeManagedAccounts: [aL] }
    const uB: Partial<GS> = { claudeManagedAccounts: [aB] }
    ;[uL, uB].forEach((x) => applyUpd(curGS, x, x))
    eq([uL.accountCooldowns, uL.accountFallbackCooldowns], [U, U])
    eq([uB.accountCooldowns?.claude, uB.accountFallbackCooldowns?.claude], [{}, {}])
    const hC = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/c' }
    const sp = { kind: 'managed' as const, accountId: 'c1' }
    const cCut = { id: 'ch1', home: hC, sourceProof: sp, cut: { ...cut, chain: 0, fence: 1 } }
    const skipHome = async () => !Object.assign(stC, { claudeManagedAccounts: [aB] })
    const rD = { settings: () => stC, saveState: (x: object) => Object.assign(stC, x), skipHome }
    await recCd(CL, [cCut], 0, NOW, [a0], () => true, rD)
    eq(stC.accountCooldowns, U)
    const gB = (rAt: number) => [{ ...win(100, rAt), id: 'gemini-pro', name: 'G', group: 'Gemini' }]
    const agyB = (accountId: string, updatedAt: number, rAt: number) => {
      const rateLimits = rdg(AG, { updatedAt, buckets: gB(rAt) })
      return { accountId, email: '', active: false, selected: accountId === 'a', rateLimits }
    }
    const agyC = vi.fn(() => [agyB('a', AT, t1), agyB('b', SAT, t1)])
    const aOn: Partial<GS> = { automaticAccountSwitching: true }
    let curA: Partial<GS> = aOn
    const rl0 = { cachedAccountUsage: () => new Map(), cachedUsageRevision: () => 1 }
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
    type Blk = typeof w1 | (typeof bC & { resetsAt?: number })
    const uOf = codec.cooldownUpdatesFromCut
    const uK = (blockers: Blk[], x = uOf(CX, m('a1'), { turnEndedAt: AT, blockers }, NOW)) => [
      x.explicit,
      Object.keys(x.guessed)
    ]
    const u2 = [...uK([w1, bC]), ...uK([w1, { ...bC, resetsAt: t2 }])]
    eq(u2, [{}, ['v1:m:a1:all'], { 'v1:m:a1:all': t2 }, []])
    eq(uK([{ ...w0, minutes: 300 }, bC]), [{ 'v1:m:a1:x.w.300': t1 }, ['v1:m:a1:x.credits']])
  })
})
