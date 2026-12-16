import { describe, expect, it } from 'vitest'
import {
  cooldownEntriesFromCut,
  decodeAccountCooldownKey as decode,
  effectiveCutCooldownResetAt,
  encodeAccountCooldownKey as encode,
  hostCooldownPayer,
  indexProviderCooldowns,
  prunePayerCooldowns
} from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  deriveAccountQuotaDemand as demandOf,
  earliestViablePayerResetAt,
  evaluatePayerDemand as evalDemand,
  payerCooldownUntil as cdUntil
} from '../../../shared/agent-accounts/next-account-in-order'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../shared/settings/host-owned-settings'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownKey, agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { isCodexHostAccountBlocked } from '../../codex/history/resume/codex-resume-account-eligibility'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'

const NOW = 1_800_000_000_000
const H = 3_600_000
const STALE = 30 * 60_000
const m = (id: string) => ({ kind: 'managed' as const, id })
const win = (usedPercent: number, resetsAt: number | null) => ({
  usedPercent,
  windowMinutes: 300,
  resetsAt,
  resetDescription: null
})
const rdg = (p: ProviderRateLimits['provider'], extra: Partial<ProviderRateLimits> = {}) => ({
  provider: p,
  session: win(20, NOW + H),
  weekly: win(20, NOW + 24 * H),
  updatedAt: NOW - 1_000,
  error: null,
  status: 'ok' as const,
  ...extra
})

describe('account cooldown codec and demand evaluator', () => {
  it('encodes/decodes v1, AGY canonical writes, aliases, legacy reads, and rejects malformed keys', () => {
    expect(encode('claude', { kind: 'system' }, 'c.5h')).toBe('v1:s:c.5h')
    expect(decode('claude', 'v1:s:c.5h')?.bucket).toBe('c.5h')
    expect(hostCooldownPayer('claude', 'a1', true)).toEqual({ kind: 'system' })
    for (const id of ['a:gemini', 'a%3Agemini', 'v1:m:b:c.5h', 'user/1:2']) {
      const k = encode('antigravity', m(id), 'a.all') ?? ''
      expect(decode('antigravity', k)).toEqual({ payer: m(id), bucket: 'a.all', legacy: false })
    }
    expect(agyCooldownKey('a1', 'gemini')).toBe('v1:m:a1:a.gemini')
    expect(agyCooldownKey('auth:oauth-business:a1', '3p')).toBe('v1:m:a1:a.3p')
    expect(agyCooldownUntil({ 'a1:gemini': NOW + H }, 'a1', 'gemini', NOW)).toBe(NOW + H)
    const boot = decode('antigravity', 'auth:oauth-business:boot:abc')
    expect(boot?.payer).toEqual(m('auth:oauth-business:boot:abc'))
    const sys = decode('claude', HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
    expect(sys?.payer).toEqual({ kind: 'system' })
    expect(decode('antigravity', 'acct:gemini')?.bucket).toBe('a.gemini')
    expect(decode('antigravity', 'acct:custom')?.bucket).toBe('all')
    const bad = [
      ['claude', 'v1:m:a:bad'],
      ['claude', 'v1:m:a:all:'],
      ['codex', 'v1:m:a:x.w.0'],
      ['claude', 'v1:m:%E0%A4%A:all'],
      ['antigravity', 'v1:m:a:a.GEMINI']
    ] as const
    for (const [p, k] of bad) {
      expect(decode(p, k)).toBeUndefined()
    }
    expect(encode('claude', m('\uD800'), 'all')).toBeUndefined()
    expect(encode('claude', m('x'.repeat(300)), 'all')).toBeUndefined()
  })

  it('isolates Fable vs ordinary (opusplan/prefixed/targetHold) and ignores nameless AGY buckets', async () => {
    const p = m('a1')
    const f = demandOf({ provider: 'claude', model: 'claude-fable-4' })
    const o = demandOf({ provider: 'claude', model: 'claude-sonnet-4-6' })
    const u = demandOf({ provider: 'claude', group: 'unknown' })
    expect([f.scope, o.scope, u.scope]).toEqual(['fable', 'ordinary', 'unknown'])
    for (const model of ['opusplan', 'best', 'claude', 'global.anthropic.claude-sonnet-4-5']) {
      expect(demandOf({ provider: 'claude', model }).scope).toBe('ordinary')
    }
    const cdF = { [encode('claude', p, 'c.fableWeekly') ?? '']: NOW + H }
    const cdO = { [encode('claude', p, 'c.ordinaryWeekly') ?? '']: NOW + H }
    expect(cdUntil('claude', [p], f, cdF, NOW)).toBe(NOW + H)
    expect(cdUntil('claude', [p], o, cdF, NOW)).toBeUndefined()
    expect(cdUntil('claude', [p], o, cdO, NOW)).toBe(NOW + H)
    expect(cdUntil('claude', [p], f, cdO, NOW)).toBeUndefined()
    for (const s of ['c.5h', 'c.7d', 'c.credits']) {
      const cd = { [encode('claude', p, s) ?? '']: NOW + 2 * H }
      expect(cdUntil('claude', [p], f, cd, NOW)).toBe(NOW + 2 * H)
      expect(cdUntil('claude', [p], o, cd, NOW)).toBe(NOW + 2 * H)
    }
    const fs = rdg('claude', { fableWeekly: win(100, NOW + 3 * H) })
    const st = (d: ReturnType<typeof demandOf>, r: ProviderRateLimits) =>
      evalDemand(d, r, NOW, { staleMs: STALE }).status
    expect([st(f, fs), st(o, fs), st(u, rdg('claude'))]).toEqual(['spent', 'room', 'unknown'])
    const getS = () => ({ accountCooldowns: { claude: cdF } })
    const hold = switchTargetHold('claude', getS, () => null)
    expect(hold('a1', 'opusplan', NOW)).toBeUndefined()
    expect(hold('a1', 'claude-fable-4', NOW)).toBe(NOW + H)
    const holds = new UsageLimitAccountHolds()
    const hA = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/tmp/a' }
    const rec = {
      provider: 'claude',
      options: { model: 'claude-sonnet-4-6' },
      location: { wslDistro: null },
      accountHome: hA,
      launchedAccount: { route: 'managed', accountId: 'src', home: hA, fence: 1 }
    }
    const cut = { turnItemId: 't1', resetsAt: NOW + 2 * H, turnEndedAt: NOW - 1_000, fence: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these host/record fields
    const host = {
      store: { getRecord: () => rec },
      launchAccountHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/b' }),
      usageLimitAutoContinue: {
        launchAccountId: () => 'a1',
        automaticSwitchAdapters: new Map([['claude', { targetHold: hold }]])
      }
    } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
    await holds.attribute('c1', host, cut, NOW)
    expect(holds.verdict('c1', cut, NOW).resetsAt).toBe(NOW)
    const nameless = rdg('antigravity', { buckets: [{ ...win(100, NOW + H), name: 'Misc' }] })
    expect(st({ provider: 'antigravity', scope: '3p' }, nameless)).toBe('unknown')
  })

  it('handles partial resets, stale retention, restart, pruning, and Codex system-default staleness', () => {
    const d = demandOf({ provider: 'claude', model: 'claude-fable-4' })
    const [p1, p2] = [m('a'), m('b')]
    const cd = indexProviderCooldowns('claude', {
      [encode('claude', p1, 'c.5h') ?? '']: NOW + H,
      [encode('claude', p1, 'c.fableWeekly') ?? '']: NOW + 4 * H
    })
    const v1 = evalDemand(d, null, NOW, { payers: [p1], cd, staleMs: STALE })
    const rNull = rdg('claude', { session: win(100, null) })
    const v2 = evalDemand(d, rNull, NOW, { payers: [p2], cd, staleMs: STALE })
    expect(v1.freesAt).toBe(NOW + 4 * H)
    expect(v2.freesAt).toBeNull()
    expect(earliestViablePayerResetAt([v2, v1], NOW)).toBe(NOW + 4 * H)
    const stale = rdg('claude', { updatedAt: NOW - STALE - 60_000, session: win(100, NOW + H) })
    const sAt = (at: number) =>
      evalDemand(d, stale, NOW, { auth: { lastAuthenticatedAt: at }, staleMs: STALE }).status
    expect([sAt(stale.updatedAt - 1), sAt(stale.updatedAt + 1)]).toEqual(['spent', 'unknown'])
    const cut = { turnEndedAt: NOW - 5_000 }
    const fb = NOW - 5_000 + DEFAULT_ACCOUNT_COOLDOWN_MS
    const saved = JSON.parse(JSON.stringify(cooldownEntriesFromCut('claude', p1, cut, NOW)))
    expect(effectiveCutCooldownResetAt(cut, NOW)).toBe(fb)
    expect(cdUntil('claude', [p1], d, saved, NOW)).toBe(fb)
    const mix = { a1: NOW + H, 'v1:m:a1:c.5h': NOW + 2 * H, 'v1:s:c.5h': NOW + 3 * H }
    expect(prunePayerCooldowns('claude', mix, [m('a1')])).toEqual({ 'v1:s:c.5h': NOW + 3 * H })

    const staleCx = rdg('codex', { updatedAt: NOW - STALE - 60_000, session: win(100, NOW + H) })
    const stamp = (accountId: string | null) => ({
      ...staleCx,
      usageMetadata: { readingAccount: { accountId, runtime: 'host' as const, wslDistro: null } }
    })
    const obs = indexAccountUsageObservations(stamp(null), [
      { accountId: 'cx-1', rateLimits: stamp('cx-1') }
    ])
    const cx = {
      id: 'cx-1',
      email: 'c@e',
      managedHomePath: '/tmp/cx',
      managedHomeRuntime: 'host' as const,
      createdAt: 0,
      updatedAt: NOW,
      lastAuthenticatedAt: staleCx.updatedAt - 1
    }
    const blk = (accountId: string | null, codex: Record<string, number>, withObs = false) =>
      isCodexHostAccountBlocked({
        accountId,
        settings: { codexManagedAccounts: [cx], accountCooldowns: { codex } },
        observations: withObs ? obs : undefined,
        now: NOW
      })
    for (const k of ['x.w.300', 'x.w.10080', 'x.w.43200', 'x.credits']) {
      expect(blk('cx-1', { [`v1:m:cx-1:${k}`]: NOW + H })).toBe(true)
    }
    expect(blk(null, { 'v1:s:x.w.300': NOW + H })).toBe(true)
    expect(blk('cx-1', { 'v1:m:cx-1:x.w.300': NOW - 1 })).toBe(false)
    expect(blk(null, {}, true)).toBe(false)
    expect(blk('cx-1', {}, true)).toBe(true)
  })
})
