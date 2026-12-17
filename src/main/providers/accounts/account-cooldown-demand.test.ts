import { describe, expect, it } from 'vitest'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as demandEval from '../../../shared/agent-accounts/next-account-in-order'
import * as fbCd from '../../../shared/settings/account-fallback-cooldowns'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations as idxObs } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits as R } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { isCodexHostAccountBlocked } from '../../codex/history/resume/codex-resume-account-eligibility'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'

const [NOW, H, STALE] = [1_800_000_000_000, 3_600_000, 30 * 60_000]
const m = (id: string) => ({ kind: 'managed' as const, id })
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const win = (usedPercent: number, resetsAt: number | null) =>
  ({ usedPercent, windowMinutes: 300, resetsAt, resetDescription: null }) as const
const baseR = { updatedAt: NOW - 1_000, error: null, status: 'ok' as const }
const baseW = { session: win(20, NOW + H), weekly: win(20, NOW + 24 * H), ...baseR }
const rdg = (provider: R['provider'], x: Partial<R> = {}) => ({ provider, ...baseW, ...x })
const tag = (r: R, accountId: string | null) => {
  const readingAccount = { accountId, runtime: 'host' as const, wslDistro: null }
  return { ...r, usageMetadata: { readingAccount } }
}
const { encodeAccountCooldownKey: enc, decodeAccountCooldownKey: dec } = codec
const { deriveAccountQuotaDemand: demandOf, evaluatePayerDemand: evalD } = demandEval
const cdU = demandEval.payerCooldownUntil

describe('account cooldown codec and demand evaluator', () => {
  it('encodes/decodes v1, AGY canonical writes, aliases, legacy reads, and rejects malformed keys', () => {
    const sys = { kind: 'system' as const }
    const v1s = [enc('claude', sys, 'c.5h'), dec('claude', 'v1:s:c.5h')?.bucket]
    eq([...v1s, codec.hostCooldownPayer('claude', 'a1', true)], ['v1:s:c.5h', 'c.5h', sys])
    for (const id of ['a:gemini', 'a%3Agemini', 'v1:m:b:c.5h', 'user/1:2']) {
      const k = enc('antigravity', m(id), 'a.all') ?? ''
      eq(dec('antigravity', k), { payer: m(id), bucket: 'a.all', legacy: false })
    }
    const agyK = [agyCooldownKey('a1', 'gemini'), agyCooldownKey('auth:oauth-business:a1', '3p')]
    const agyU = agyCooldownUntil({ 'a1:gemini': NOW + H }, 'a1', 'gemini', NOW)
    eq([...agyK, agyU], ['v1:m:a1:a.gemini', 'v1:m:a1:a.3p', NOW + H])
    const boot = dec('antigravity', 'auth:oauth-business:boot:abc')?.payer
    const sysD = dec('claude', HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)?.payer
    eq([boot, sysD], [m('auth:oauth-business:boot:abc'), sys])
    const [ag1, ag2] = [dec('antigravity', 'acct:gemini'), dec('antigravity', 'acct:custom')]
    eq([ag1?.bucket, ag2?.bucket], ['a.gemini', 'all'])
    const badC = ['v1:m:a:bad', 'v1:m:a:all:', 'v1:m:%E0%A4%A:all'].map((k) => dec('claude', k))
    const badO = [dec('codex', 'v1:m:a:x.w.0'), dec('antigravity', 'v1:m:a:a.GEMINI')]
    const badE = [enc('claude', m('\uD800'), 'all'), enc('claude', m('x'.repeat(300)), 'all')]
    const bad = [...badC, ...badO, ...badE]
    eq(
      bad.filter((v) => v !== undefined),
      []
    )
  })
  it('isolates Fable vs ordinary (buckets, fallbacks, demand switch, null reset) and AGY', async () => {
    const p = m('a1')
    const dC = (model?: string, group?: string) => demandOf({ provider: 'claude', model, group })
    const [f, o, u] = [dC('claude-fable-4'), dC('claude-sonnet-4-6'), dC(undefined, 'unknown')]
    const ordM = ['opusplan', 'best', 'claude', 'global.anthropic.claude-sonnet-4-5']
    const ordS = ordM.map((x) => dC(x).scope)
    eq([f.scope, o.scope, u.scope], ['fable', 'ordinary', 'unknown'])
    eq(ordS, ['ordinary', 'ordinary', 'ordinary', 'ordinary'])
    const [kf, ko, ka] = ['v1:m:a1:c.fableWeekly', 'v1:m:a1:c.ordinaryWeekly', 'v1:m:a1:all']
    const [cdF, cdO] = [{ [kf]: NOW + H }, { [ko]: NOW + H }]
    const got = [cdU('claude', [p], f, cdF, NOW), cdU('claude', [p], o, cdF, NOW)]
    const gotO = [cdU('claude', [p], o, cdO, NOW), cdU('claude', [p], f, cdO, NOW)]
    eq([...got, ...gotO], [NOW + H, undefined, NOW + H, undefined])
    for (const s of ['c.5h', 'c.7d', 'c.credits']) {
      const cd = { [enc('claude', p, s)!]: NOW + 2 * H }
      const pair = [cdU('claude', [p], f, cd, NOW), cdU('claude', [p], o, cd, NOW)]
      eq(pair, [NOW + 2 * H, NOW + 2 * H])
    }
    const fs = rdg('claude', { fableWeekly: win(100, NOW + 3 * H), updatedAt: NOW })
    const st = (d: ReturnType<typeof demandOf>, r: R) => evalD(d, r, NOW, { staleMs: STALE }).status
    const nSess = rdg('claude', { session: win(100, null), fableWeekly: win(20, NOW + H) })
    const rN = demandEval.demandReadingShowsRoom(nSess, f)
    eq([st(f, fs), st(o, fs), st(u, rdg('claude')), rN], ['spent', 'room', 'unknown', false])
    const claude = { [kf]: NOW + H, [ka]: NOW + H }
    const fbS = { accountCooldowns: { claude }, accountFallbackCooldowns: { claude } }
    const obsA1 = (x: Partial<R>) => {
      const rateLimits = tag(rdg('claude', { updatedAt: NOW, ...x }), 'a1')
      return idxObs(null, [{ accountId: 'a1', rateLimits }])
    }
    const [oObs, fObs] = [obsA1({}), obsA1({ fableWeekly: win(20, NOW + H) })]
    const c1 = fbCd.clearFallbackCooldownAfterSuccess(fbS, 'claude', 'a1', NOW)?.accountCooldowns
    const c2 = fbCd.clearFallbackCooldownsAfterReadings(fbS, 'claude', oObs)?.accountCooldowns
    const c3 = fbCd.clearFallbackCooldownsAfterReadings(fbS, 'claude', fObs)?.accountCooldowns
    eq([c1?.claude, c2?.claude, c3?.claude], [{ [kf]: NOW + H }, { [kf]: NOW + H }, {}])
    const recC = fbCd.createProviderRecoveryCheck('claude', oObs, () => true)
    const getH = () => ({ accountCooldowns: { claude: cdF } })
    const hold = switchTargetHold('claude', getH, () => null)
    const hOut = [recC(kf, NOW - H), recC(ka, NOW - H), hold('a1', 'opusplan', NOW)]
    eq([...hOut, hold('a1', 'claude-fable-4', NOW)], [false, true, undefined, NOW + H])
    const holds = new UsageLimitAccountHolds()
    const hA = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/tmp/a' }
    const la = { route: 'managed', accountId: 'src', home: hA, fence: 1 }
    const r0 = { provider: 'claude', options: { model: 'claude-fable-4' }, accountHome: hA }
    const rec = { ...r0, location: { wslDistro: null }, launchedAccount: la }
    const cut = { turnItemId: 't1', resetsAt: NOW + 2 * H, turnEndedAt: NOW - 1_000, fence: 1 }
    const sc = { scope: 's', account: { key: 'a1', read: () => fs, refresh: () => false } }
    const [adapters, accountUsage] = [new Map([['claude', { targetHold: hold }]]), async () => sc]
    const launchAccountHome = async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/b' })
    const uac = { launchAccountId: () => 'a1', accountUsage, automaticSwitchAdapters: adapters }
    const store = { getRecord: () => rec }
    type HArg = Parameters<UsageLimitAccountHolds['attribute']>[1]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these host/record fields
    const h = { store, launchAccountHome, usageLimitAutoContinue: uac } as unknown as HArg
    await holds.attribute('c1', h, cut, NOW)
    const vBefore = holds.verdict('c1', cut, NOW).resetsAt
    rec.options.model = 'claude-sonnet-4-6'
    await holds.attribute('c1', h, cut, NOW)
    const nameless = rdg('antigravity', { buckets: [{ ...win(100, NOW + H), name: 'Misc' }] })
    const agyU = st({ provider: 'antigravity', scope: '3p' }, nameless)
    eq([vBefore, holds.verdict('c1', cut, NOW).resetsAt, agyU], [NOW + 3 * H, NOW, 'unknown'])
  })
  it('handles partial resets, stale retention, restart, pruning, and Codex system-default staleness', () => {
    const [d, p1, p2] = [demandOf({ provider: 'claude', model: 'claude-fable-4' }), m('a'), m('b')]
    const rawCd = { 'v1:m:a:c.5h': NOW + H, 'v1:m:a:c.fableWeekly': NOW + 4 * H }
    const cd = codec.indexProviderCooldowns('claude', rawCd)
    const v1 = evalD(d, null, NOW, { payers: [p1], cd, staleMs: STALE })
    const rN = rdg('claude', { session: win(100, null) })
    const v2 = evalD(d, rN, NOW, { payers: [p2], cd, staleMs: STALE })
    const ear = demandEval.earliestViablePayerResetAt([v2, v1], NOW)
    eq([v1.freesAt, v2.freesAt, ear], [NOW + 4 * H, null, NOW + 4 * H])
    const staleW = { updatedAt: NOW - STALE - 60_000, session: win(100, NOW + H) }
    const [stale, staleCx] = [rdg('claude', staleW), rdg('codex', staleW)]
    const sAt = (at: number) =>
      evalD(d, stale, NOW, { auth: { lastAuthenticatedAt: at }, staleMs: STALE }).status
    const [cut, fb] = [{ turnEndedAt: NOW - 5_000 }, NOW - 5_000 + fbCd.DEFAULT_ACCOUNT_COOLDOWN_MS]
    const uG = codec.cooldownUpdatesFromCut('claude', p1, cut, NOW).guessed
    const saved = JSON.parse(JSON.stringify(uG))
    const mix = { a1: NOW + H, 'v1:m:a1:c.5h': NOW + 2 * H, 'v1:s:c.5h': NOW + 3 * H }
    eq([sAt(stale.updatedAt - 1), sAt(stale.updatedAt + 1)], ['spent', 'unknown'])
    eq([codec.effectiveCutCooldownResetAt(cut, NOW), cdU('claude', [p1], d, saved, NOW)], [fb, fb])
    eq(codec.prunePayerCooldowns('claude', mix, [m('a1')]), { 'v1:s:c.5h': NOW + 3 * H })
    const cxRow = { accountId: 'cx-1', rateLimits: tag(staleCx, 'cx-1') }
    const obs = idxObs(tag(staleCx, null), [cxRow])
    const cx0 = { id: 'cx-1', email: 'c@e', managedHomePath: '/tmp/cx', createdAt: 0 }
    const cx1 = { managedHomeRuntime: 'host' as const, updatedAt: NOW }
    const cx = { ...cx0, ...cx1, lastAuthenticatedAt: staleCx.updatedAt - 1 }
    const blk = (accountId: string | null, codex: Record<string, number>, withObs = false) => {
      const settings = { codexManagedAccounts: [cx], accountCooldowns: { codex } }
      const observations = withObs ? obs : undefined
      return isCodexHostAccountBlocked({ accountId, settings, observations, now: NOW })
    }
    const cxK = ['x.w.300', 'x.w.10080', 'x.w.43200', 'x.credits']
    const cxB = cxK.map((k) => blk('cx-1', { [`v1:m:cx-1:${k}`]: NOW + H }))
    const b1 = blk(null, { 'v1:s:x.w.300': NOW + H })
    const b2 = blk('cx-1', { 'v1:m:cx-1:x.w.300': NOW - 1 })
    eq(cxB, [true, true, true, true])
    eq([b1, b2, blk(null, {}, true), blk('cx-1', {}, true)], [true, false, false, true])
  })
})
