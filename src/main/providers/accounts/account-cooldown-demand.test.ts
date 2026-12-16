import { describe, expect, it } from 'vitest'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as demandEval from '../../../shared/agent-accounts/next-account-in-order'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../shared/settings/host-owned-settings'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { isCodexHostAccountBlocked } from '../../codex/history/resume/codex-resume-account-eligibility'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'

const [NOW, H, STALE] = [1_800_000_000_000, 3_600_000, 30 * 60_000]
const m = (id: string) => ({ kind: 'managed' as const, id })
const win = (usedPercent: number, resetsAt: number | null) =>
  ({ usedPercent, windowMinutes: 300, resetsAt, resetDescription: null }) as const
const baseR = { updatedAt: NOW - 1_000, error: null, status: 'ok' as const }
const rdg = (provider: ProviderRateLimits['provider'], x: Partial<ProviderRateLimits> = {}) => {
  const [session, weekly] = [win(20, NOW + H), win(20, NOW + 24 * H)]
  return { provider, session, weekly, ...baseR, ...x }
}
const { encodeAccountCooldownKey: enc, decodeAccountCooldownKey: dec } = codec
const { deriveAccountQuotaDemand: demandOf, evaluatePayerDemand: evalD } = demandEval
const cdU = demandEval.payerCooldownUntil

describe('account cooldown codec and demand evaluator', () => {
  it('encodes/decodes v1, AGY canonical writes, aliases, legacy reads, and rejects malformed keys', () => {
    const sys = { kind: 'system' as const }
    const e5 = enc('claude', sys, 'c.5h')
    expect([e5, dec('claude', 'v1:s:c.5h')?.bucket]).toEqual(['v1:s:c.5h', 'c.5h'])
    expect(codec.hostCooldownPayer('claude', 'a1', true)).toEqual(sys)
    for (const id of ['a:gemini', 'a%3Agemini', 'v1:m:b:c.5h', 'user/1:2']) {
      const k = enc('antigravity', m(id), 'a.all') ?? ''
      expect(dec('antigravity', k)).toEqual({ payer: m(id), bucket: 'a.all', legacy: false })
    }
    expect(agyCooldownKey('a1', 'gemini')).toBe('v1:m:a1:a.gemini')
    expect(agyCooldownKey('auth:oauth-business:a1', '3p')).toBe('v1:m:a1:a.3p')
    expect(agyCooldownUntil({ 'a1:gemini': NOW + H }, 'a1', 'gemini', NOW)).toBe(NOW + H)
    const boot = dec('antigravity', 'auth:oauth-business:boot:abc')
    expect(boot?.payer).toEqual(m('auth:oauth-business:boot:abc'))
    expect(dec('claude', HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)?.payer).toEqual(sys)
    const [ag1, ag2] = [dec('antigravity', 'acct:gemini'), dec('antigravity', 'acct:custom')]
    expect([ag1?.bucket, ag2?.bucket]).toEqual(['a.gemini', 'all'])
    const badC = ['v1:m:a:bad', 'v1:m:a:all:', 'v1:m:%E0%A4%A:all'].map((k) => dec('claude', k))
    const badO = [dec('codex', 'v1:m:a:x.w.0'), dec('antigravity', 'v1:m:a:a.GEMINI')]
    expect([...badC, ...badO].every((v) => v === undefined)).toBe(true)
    const badE = [enc('claude', m('\uD800'), 'all'), enc('claude', m('x'.repeat(300)), 'all')]
    expect(badE).toEqual([undefined, undefined])
  })

  it('isolates Fable vs ordinary (opusplan/prefixed/targetHold) and ignores nameless AGY buckets', async () => {
    const p = m('a1')
    const f = demandOf({ provider: 'claude', model: 'claude-fable-4' })
    const o = demandOf({ provider: 'claude', model: 'claude-sonnet-4-6' })
    const u = demandOf({ provider: 'claude', group: 'unknown' })
    expect([f.scope, o.scope, u.scope]).toEqual(['fable', 'ordinary', 'unknown'])
    const ordModels = ['opusplan', 'best', 'claude', 'global.anthropic.claude-sonnet-4-5']
    const ordScopes = ordModels.map((model) => demandOf({ provider: 'claude', model }).scope)
    expect(ordScopes).toEqual(['ordinary', 'ordinary', 'ordinary', 'ordinary'])
    const cdF = { [enc('claude', p, 'c.fableWeekly') ?? '']: NOW + H }
    const cdO = { [enc('claude', p, 'c.ordinaryWeekly') ?? '']: NOW + H }
    const got = [
      cdU('claude', [p], f, cdF, NOW),
      cdU('claude', [p], o, cdF, NOW),
      cdU('claude', [p], o, cdO, NOW),
      cdU('claude', [p], f, cdO, NOW)
    ]
    expect(got).toEqual([NOW + H, undefined, NOW + H, undefined])
    for (const s of ['c.5h', 'c.7d', 'c.credits']) {
      const cd = { [enc('claude', p, s) ?? '']: NOW + 2 * H }
      expect(cdU('claude', [p], f, cd, NOW)).toBe(NOW + 2 * H)
      expect(cdU('claude', [p], o, cd, NOW)).toBe(NOW + 2 * H)
    }
    const fs = rdg('claude', { fableWeekly: win(100, NOW + 3 * H) })
    const st = (d: ReturnType<typeof demandOf>, r: ProviderRateLimits) =>
      evalD(d, r, NOW, { staleMs: STALE }).status
    expect([st(f, fs), st(o, fs), st(u, rdg('claude'))]).toEqual(['spent', 'room', 'unknown'])
    const getS = () => ({ accountCooldowns: { claude: cdF } })
    const hold = switchTargetHold('claude', getS, () => null)
    expect(hold('a1', 'opusplan', NOW)).toBeUndefined()
    expect(hold('a1', 'claude-fable-4', NOW)).toBe(NOW + H)
    const holds = new UsageLimitAccountHolds()
    const hA = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/tmp/a' }
    const la = { route: 'managed', accountId: 'src', home: hA, fence: 1 }
    const r0 = { provider: 'claude', options: { model: 'claude-sonnet-4-6' } }
    const rec = { ...r0, location: { wslDistro: null }, accountHome: hA, launchedAccount: la }
    const cut = { turnItemId: 't1', resetsAt: NOW + 2 * H, turnEndedAt: NOW - 1_000, fence: 1 }
    const launchAccountHome = async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/b' })
    const adapters = new Map([['claude', { targetHold: hold }]])
    const uac = { launchAccountId: () => 'a1', automaticSwitchAdapters: adapters }
    type HArg = Parameters<UsageLimitAccountHolds['attribute']>[1]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these host/record fields
    const h = {
      store: { getRecord: () => rec },
      launchAccountHome,
      usageLimitAutoContinue: uac
    } as unknown as HArg
    await holds.attribute('c1', h, cut, NOW)
    expect(holds.verdict('c1', cut, NOW).resetsAt).toBe(NOW)
    const nameless = rdg('antigravity', { buckets: [{ ...win(100, NOW + H), name: 'Misc' }] })
    expect(st({ provider: 'antigravity', scope: '3p' }, nameless)).toBe('unknown')
  })

  it('handles partial resets, stale retention, restart, pruning, and Codex system-default staleness', () => {
    const d = demandOf({ provider: 'claude', model: 'claude-fable-4' })
    const [p1, p2] = [m('a'), m('b')]
    const cd = codec.indexProviderCooldowns('claude', {
      [enc('claude', p1, 'c.5h') ?? '']: NOW + H,
      [enc('claude', p1, 'c.fableWeekly') ?? '']: NOW + 4 * H
    })
    const v1 = evalD(d, null, NOW, { payers: [p1], cd, staleMs: STALE })
    const rN = rdg('claude', { session: win(100, null) })
    const v2 = evalD(d, rN, NOW, { payers: [p2], cd, staleMs: STALE })
    expect([v1.freesAt, v2.freesAt]).toEqual([NOW + 4 * H, null])
    expect(demandEval.earliestViablePayerResetAt([v2, v1], NOW)).toBe(NOW + 4 * H)
    const stale = rdg('claude', { updatedAt: NOW - STALE - 60_000, session: win(100, NOW + H) })
    const sAt = (at: number) =>
      evalD(d, stale, NOW, { auth: { lastAuthenticatedAt: at }, staleMs: STALE }).status
    expect([sAt(stale.updatedAt - 1), sAt(stale.updatedAt + 1)]).toEqual(['spent', 'unknown'])
    const [cut, fb] = [{ turnEndedAt: NOW - 5_000 }, NOW - 5_000 + DEFAULT_ACCOUNT_COOLDOWN_MS]
    const saved = JSON.parse(JSON.stringify(codec.cooldownEntriesFromCut('claude', p1, cut, NOW)))
    expect(codec.effectiveCutCooldownResetAt(cut, NOW)).toBe(fb)
    expect(cdU('claude', [p1], d, saved, NOW)).toBe(fb)
    const mix = { a1: NOW + H, 'v1:m:a1:c.5h': NOW + 2 * H, 'v1:s:c.5h': NOW + 3 * H }
    const kept = codec.prunePayerCooldowns('claude', mix, [m('a1')])
    expect(kept).toEqual({ 'v1:s:c.5h': NOW + 3 * H })
    const staleCx = rdg('codex', { updatedAt: NOW - STALE - 60_000, session: win(100, NOW + H) })
    const stamp = (accountId: string | null) => ({
      ...staleCx,
      usageMetadata: { readingAccount: { accountId, runtime: 'host' as const, wslDistro: null } }
    })
    const obs = indexAccountUsageObservations(stamp(null), [
      { accountId: 'cx-1', rateLimits: stamp('cx-1') }
    ])
    const cx0 = { id: 'cx-1', email: 'c@e', managedHomePath: '/tmp/cx' }
    const cx1 = { managedHomeRuntime: 'host' as const, createdAt: 0, updatedAt: NOW }
    const cx = { ...cx0, ...cx1, lastAuthenticatedAt: staleCx.updatedAt - 1 }
    const blk = (accountId: string | null, codex: Record<string, number>, withObs = false) => {
      const settings = { codexManagedAccounts: [cx], accountCooldowns: { codex } }
      const observations = withObs ? obs : undefined
      return isCodexHostAccountBlocked({ accountId, settings, observations, now: NOW })
    }
    const cxKeys = ['x.w.300', 'x.w.10080', 'x.w.43200', 'x.credits']
    const cxBlocked = cxKeys.map((k) => blk('cx-1', { [`v1:m:cx-1:${k}`]: NOW + H }))
    expect(cxBlocked).toEqual([true, true, true, true])
    expect(blk(null, { 'v1:s:x.w.300': NOW + H })).toBe(true)
    expect(blk('cx-1', { 'v1:m:cx-1:x.w.300': NOW - 1 })).toBe(false)
    expect([blk(null, {}, true), blk('cx-1', {}, true)]).toEqual([false, true])
  })
})
