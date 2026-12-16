import { describe, expect, it } from 'vitest'
import {
  cooldownEntriesFromCut,
  decodeAccountCooldownKey,
  effectiveCutCooldownResetAt,
  encodeAccountCooldownKey,
  hostCooldownPayer,
  indexProviderCooldowns,
  prunePayerCooldowns
} from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  deriveAccountQuotaDemand,
  earliestViablePayerResetAt,
  evaluatePayerDemand,
  payerCooldownUntil
} from '../../../shared/agent-accounts/next-account-in-order'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../shared/settings/host-owned-settings'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexHostAccountBlocked } from '../../codex/history/resume/codex-resume-account-eligibility'
import { applyAutomaticAccountSwitchSettingsUpdate } from '../../persistence/applying-settings/automatic-account-switch-settings-update'
import { recordManagedSourceCooldowns } from './automatic-switch-source-recording'
import { earliestOtherCoolingDownAccountResetAt } from '../../runtime/agent-session/installation/usage-limit-account-usage'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const STALE = 30 * 60_000
const m = (id: string) => ({ kind: 'managed' as const, id })
const w = (usedPercent: number, windowMinutes: number, resetsAt: number | null) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})
const reading = (
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits => ({
  provider,
  session: w(20, 300, NOW + HOUR),
  weekly: w(20, 10080, NOW + 24 * HOUR),
  updatedAt: NOW - 1_000,
  error: null,
  status: 'ok',
  ...overrides
})

describe('account cooldown codec and demand evaluator', () => {
  it('encodes/decodes versioned keys, aliases, system-default, legacy marks, and rejects malformed/colliding IDs', () => {
    const sysKey = encodeAccountCooldownKey('claude', { kind: 'system' }, 'c.5h')
    expect(sysKey).toBe('v1:s:c.5h')
    expect(decodeAccountCooldownKey('claude', sysKey!)).toEqual({
      payer: { kind: 'system' },
      bucket: 'c.5h',
      legacy: false
    })
    expect(hostCooldownPayer('claude', 'acct-1', true)).toEqual({ kind: 'system' })
    for (const id of ['a:gemini', 'a%3Agemini', 'v1:m:b:c.5h', 'user/1:2']) {
      const k = encodeAccountCooldownKey('antigravity', m(id), 'a.all')
      expect(decodeAccountCooldownKey('antigravity', k!)).toEqual({
        payer: m(id),
        bucket: 'a.all',
        legacy: false
      })
    }
    const aliasA = encodeAccountCooldownKey(
      'antigravity',
      m('auth:oauth-business:acct-1'),
      'a.gemini'
    )
    expect(aliasA).toBe(encodeAccountCooldownKey('antigravity', m('acct-1'), 'a.gemini'))
    expect(decodeAccountCooldownKey('antigravity', 'auth:oauth-business:boot:abc')?.payer).toEqual(
      m('auth:oauth-business:boot:abc')
    )
    const sysLegacy = decodeAccountCooldownKey('claude', HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
    expect(sysLegacy).toEqual({ payer: { kind: 'system' }, bucket: 'all', legacy: true })
    expect(decodeAccountCooldownKey('antigravity', 'acct:gemini')).toEqual({
      payer: m('acct'),
      bucket: 'a.gemini',
      legacy: true
    })
    expect(decodeAccountCooldownKey('antigravity', 'acct:3p')?.bucket).toBe('a.3p')
    expect(decodeAccountCooldownKey('antigravity', 'acct:all')?.bucket).toBe('a.all')
    expect(decodeAccountCooldownKey('antigravity', 'acct:custom')).toEqual({
      payer: m('acct:custom'),
      bucket: 'all',
      legacy: true
    })
    for (const [p, k] of [
      ['claude', 'v1:m:a:bad'],
      ['codex', 'v1:m:a:x.w.0'],
      ['claude', 'v1:m:%E0%A4%A:all']
    ] as const) {
      expect(decodeAccountCooldownKey(p, k)).toBeUndefined()
    }
    expect(encodeAccountCooldownKey('claude', m('\uD800'), 'all')).toBeUndefined()
    expect(encodeAccountCooldownKey('claude', m('x'.repeat(300)), 'all')).toBeUndefined()
  })

  it('separates Claude Fable vs ordinary while enforcing shared 5h/7d/credits and unknown scope conservatism', () => {
    const payer = m('acct-1')
    const fable = deriveAccountQuotaDemand({ provider: 'claude', model: 'claude-fable-4' })
    const ordinary = deriveAccountQuotaDemand({ provider: 'claude', model: 'claude-sonnet-4-6' })
    const unknown = deriveAccountQuotaDemand({ provider: 'claude', model: 'mystery-tier' })
    expect([fable.scope, ordinary.scope, unknown.scope]).toEqual(['fable', 'ordinary', 'unknown'])
    const cdFable = { [encodeAccountCooldownKey('claude', payer, 'c.fableWeekly')!]: NOW + HOUR }
    expect(payerCooldownUntil('claude', [payer], fable, cdFable, NOW)).toBe(NOW + HOUR)
    expect(payerCooldownUntil('claude', [payer], ordinary, cdFable, NOW)).toBeUndefined()
    const cdOrd = { [encodeAccountCooldownKey('claude', payer, 'c.ordinaryWeekly')!]: NOW + HOUR }
    expect(payerCooldownUntil('claude', [payer], ordinary, cdOrd, NOW)).toBe(NOW + HOUR)
    expect(payerCooldownUntil('claude', [payer], fable, cdOrd, NOW)).toBeUndefined()
    for (const shared of ['c.5h', 'c.7d', 'c.credits']) {
      const cd = { [encodeAccountCooldownKey('claude', payer, shared)!]: NOW + 2 * HOUR }
      expect(payerCooldownUntil('claude', [payer], fable, cd, NOW)).toBe(NOW + 2 * HOUR)
      expect(payerCooldownUntil('claude', [payer], ordinary, cd, NOW)).toBe(NOW + 2 * HOUR)
    }
    const fableSpent = reading('claude', { fableWeekly: w(100, 10080, NOW + 3 * HOUR) })
    expect(evaluatePayerDemand(fable, fableSpent, NOW, { staleMs: STALE }).status).toBe('spent')
    expect(evaluatePayerDemand(ordinary, fableSpent, NOW, { staleMs: STALE }).status).toBe('room')
    expect(evaluatePayerDemand(unknown, reading('claude'), NOW, { staleMs: STALE }).status).toBe(
      'unknown'
    )
  })

  it('handles partial resets, unknown alternatives, same-generation stale retention, and restart persistence', () => {
    const demand = deriveAccountQuotaDemand({ provider: 'claude', model: 'claude-fable-4' })
    const [p1, p2] = [m('a'), m('b')]
    const cd = indexProviderCooldowns('claude', {
      [encodeAccountCooldownKey('claude', p1, 'c.5h')!]: NOW + HOUR,
      [encodeAccountCooldownKey('claude', p1, 'c.fableWeekly')!]: NOW + 4 * HOUR
    })
    const v1 = evaluatePayerDemand(demand, null, NOW, { payers: [p1], cd, staleMs: STALE })
    const rUnk = reading('claude', { session: w(100, 300, null) })
    const v2 = evaluatePayerDemand(demand, rUnk, NOW, { payers: [p2], cd, staleMs: STALE })
    expect(v1).toMatchObject({ status: 'spent', freesAt: NOW + 4 * HOUR })
    expect(v2).toMatchObject({ status: 'spent', freesAt: null })
    expect(earliestViablePayerResetAt([v2, v1], NOW)).toBe(NOW + 4 * HOUR)
    const stale = reading('claude', {
      updatedAt: NOW - STALE - 60_000,
      session: w(100, 300, NOW + HOUR)
    })
    const sameGen = { auth: { lastAuthenticatedAt: stale.updatedAt - 1 }, staleMs: STALE }
    const newerGen = { auth: { lastAuthenticatedAt: stale.updatedAt + 1 }, staleMs: STALE }
    expect(evaluatePayerDemand(demand, stale, NOW, sameGen).status).toBe('spent')
    expect(evaluatePayerDemand(demand, stale, NOW, newerGen).status).toBe('unknown')
    const cut: { turnEndedAt: number; resetsAt?: number } = { turnEndedAt: NOW - 5_000 }
    const entries = cooldownEntriesFromCut('claude', p1, cut, NOW)
    const expectedFb = NOW - 5_000 + DEFAULT_ACCOUNT_COOLDOWN_MS
    expect(cut.resetsAt).toBeUndefined()
    expect(effectiveCutCooldownResetAt(cut, NOW)).toBe(expectedFb)
    const persisted: Record<string, number> = JSON.parse(JSON.stringify(entries))
    expect(payerCooldownUntil('claude', [p1], demand, persisted, NOW)).toBe(expectedFb)
  })

  it('prunes variants on removal/replacement, blocks replay revival, enforces Codex resume scope, and honors switch OFF', async () => {
    const base = getDefaultSettings('/tmp')
    const acct = {
      id: 'acct-1',
      email: 'old@example.test',
      authMethod: 'subscription-oauth' as const,
      managedAuthPath: '',
      createdAt: NOW - 20_000,
      updatedAt: NOW - 10_000,
      lastAuthenticatedAt: NOW - 10_000
    }
    const cd = {
      'acct-1': NOW + HOUR,
      'v1:m:acct-1:c.5h': NOW + 2 * HOUR,
      'v1:s:c.5h': NOW + 3 * HOUR
    }
    const keepSys = { 'v1:s:c.5h': NOW + 3 * HOUR }
    expect(prunePayerCooldowns('claude', cd, [m('acct-1')])).toEqual(keepSys)
    const updates: Partial<GlobalSettings> = {
      claudeManagedAccounts: [{ ...acct, email: 'new@example.test', lastAuthenticatedAt: NOW }]
    }
    applyAutomaticAccountSwitchSettingsUpdate(
      { ...base, claudeManagedAccounts: [acct], accountCooldowns: { claude: cd } },
      updates,
      updates
    )
    expect(updates.accountCooldowns?.claude).toEqual(keepSys)

    const state: {
      accountCooldowns: Record<string, Record<string, number>>
      automaticAccountSwitchHandledCuts: Record<string, string[]>
    } = {
      accountCooldowns: {},
      automaticAccountSwitchHandledCuts: { codex: ['c1:t1'] }
    }
    const cx = {
      id: 'cx-1',
      email: 'cx@example.test',
      managedHomePath: '/tmp/cx-1',
      managedHomeRuntime: 'host' as const,
      createdAt: NOW - 20_000,
      updatedAt: NOW,
      lastAuthenticatedAt: NOW
    }
    const mkCut = (id: string, tid: string, dt: number) => ({
      id,
      home: { variable: 'CODEX_HOME', path: '/tmp/cx-1' },
      sourceProof: { kind: 'managed' as const, accountId: 'cx-1' },
      cut: { turnItemId: tid, chain: 0, resetsAt: NOW + HOUR, turnEndedAt: NOW - dt }
    })
    await recordManagedSourceCooldowns(
      'codex',
      [mkCut('c1', 't1', 1_000), mkCut('c2', 't2', 500)],
      0,
      NOW + 1_000,
      [cx],
      () => true,
      { settings: () => state, saveState: (patch) => Object.assign(state, patch) }
    )
    expect(state.accountCooldowns?.codex).toBeUndefined()
    const blocked = (accountId: string | null, codex: Record<string, number>) =>
      isCodexHostAccountBlocked({
        accountId,
        settings: { codexManagedAccounts: [cx], accountCooldowns: { codex } },
        observations: undefined,
        now: NOW
      })
    for (const k of [
      'v1:m:cx-1:x.w.300',
      'v1:m:cx-1:x.w.10080',
      'v1:m:cx-1:x.w.43200',
      'v1:m:cx-1:x.credits'
    ]) {
      expect(blocked('cx-1', { [k]: NOW + HOUR })).toBe(true)
    }
    expect(blocked(null, { 'v1:s:x.w.300': NOW + HOUR })).toBe(true)
    expect(blocked('cx-1', { 'v1:m:cx-1:x.w.300': NOW - 1 })).toBe(false)
    const offSettings = { automaticAccountSwitching: false, codexManagedAccounts: [cx] }
    expect(earliestOtherCoolingDownAccountResetAt('codex', offSettings, NOW)).toBeUndefined()
  })
})
