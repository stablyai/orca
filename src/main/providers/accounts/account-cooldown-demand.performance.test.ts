import { describe, expect, it, vi } from 'vitest'
import { encodeAccountCooldownKey as enc } from '../../../shared/agent-accounts/account-cooldown-codec'
import { indexAccountUsageObservations as idxObs } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { createHostAccountRecovery } from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { limitProjector } from '../../runtime/terminal/recovery/terminal-limit-eligibility'
import type {
  ClaudeManagedAccount as A,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { AccountSwitchSettings as S } from './automatic-account-switch'
// Perf contract (PR #71670): cooldown/AGY/targetHold/earliestSwitchResetAt scale O(N).
const NOW = 1_800_000_000_000
const track = (cd: Record<string, number>, c = { ownKeys: 0, gets: 0 }) => ({
  c,
  proxy: new Proxy(cd, {
    ownKeys: (t) => ((c.ownKeys += 1), Reflect.ownKeys(t)),
    get: (t, p, r) => ((c.gets += 1), Reflect.get(t, p, r))
  })
})
describe('cooldown scale contract (N=10 vs 10N=100)', () => {
  it('runs 0 reads OFF, 0 roster walks warm, and O(N) lookups on AGY & targetHold sweeps', () => {
    const [id0, ord] = ['acct-0', { provider: 'claude' as const, scope: 'ordinary' as const }]
    const [o, la, r] = [{ model: 'claude-sonnet-4-6' }, { accountId: id0 }, { host: id0, wsl: {} }]
    const loc = { executionHostId: 'local', wslDistro: null }
    const rec = { provider: 'claude', options: o, location: loc, launchedAccount: la }
    const s0 = { activeClaudeManagedAccountId: id0, activeClaudeManagedAccountIdsByRuntime: r }
    const a0 = { authMethod: 'subscription-oauth' as const, managedAuthPath: '', createdAt: 0 }
    const baseA = { ...a0, updatedAt: 0, lastAuthenticatedAt: NOW - 10_000 }
    const mkA = (_: unknown, i: number): A => ({ id: `acct-${i}`, email: `u${i}@e`, ...baseA })
    const run = (n: number) => {
      const accts = Array.from({ length: n }, mkA)
      const [maps, obs] = [vi.spyOn(accts, 'map'), new Map()]
      const [gets, u] = [vi.spyOn(obs, 'get'), vi.fn(() => obs)]
      const [cd, agyCd]: [Record<string, number>, Record<string, number>] = [{}, {}]
      for (let i = 0; i < n; i += 1) {
        cd[enc('claude', { kind: 'managed', id: `acct-${i}` }, 'c.5h')!] = NOW + (i + 1) * 60_000
        ;['gemini', '3p', 'all'].forEach((g) => (agyCd[`acct-${i}:${g}`] = NOW + 60_000))
      }
      const accountCooldowns = { claude: cd }
      const base: Partial<S> = { ...s0, claudeManagedAccounts: accts, accountCooldowns }
      let s: Partial<S> = { ...base, automaticAccountSwitching: false }
      const [a, r] = [() => [], () => 1]
      const rl = { cachedAccountUsage: u, cachedAntigravityAccounts: a, cachedUsageRevision: r }
      const [getS, getRl] = [() => s, () => rl]
      const deps = usageLimitAutoContinueSwitchDeps(getS, getRl)
      const snap = () => [u.mock.calls.length, gets.mock.calls.length, maps.mock.calls.length]
      accts.forEach(() => expect(deps.earliestSwitchResetAt(rec, NOW)).toBeUndefined())
      const off = snap()
      s = { ...base, automaticAccountSwitching: true }
      expect(deps.earliestSwitchResetAt(rec, NOW)).toBe(NOW + 120_000)
      const cold = snap()
      accts.forEach(() => expect(deps.earliestSwitchResetAt(rec, NOW + 100)).toBe(NOW + 120_000))
      const [warm, agy, claude] = [snap(), track(agyCd), track(cd)]
      const af = { claude: { 'v1:m:acct-0:c.5h': cd['v1:m:acct-0:c.5h'] } }
      const holdSt = { accountCooldowns: { claude: claude.proxy }, accountFallbackCooldowns: af }
      const hold = switchTargetHold('claude', () => holdSt, getRl)
      for (let i = 0; i < n; i += 1) {
        expect(agyCooldownUntil(agy.proxy, `acct-${i}`, 'gemini', NOW)).toBe(NOW + 60_000)
        expect(hold(`acct-${i}`, ord, NOW)).toBe(NOW + (i + 1) * 60_000)
      }
      return [off, cold, warm, agy.c.ownKeys, agy.c.gets, claude.c.ownKeys, claude.c.gets]
    }
    expect(run(10)).toEqual([[0, 0, 0], [1, 9, 0], [1, 9, 0], 1, 50, 1, 20])
    expect(run(100)).toEqual([[0, 0, 0], [1, 99, 0], [1, 99, 0], 1, 500, 1, 200])
  })

  it('reuses effectiveProviderCooldowns across accounts and invalidates on slot, mark, or clock reversal', () => {
    const run = (n: number) => {
      const u = NOW + 3_600_000
      let rev = 1
      let indexes = 0
      const roster: CodexManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `acct-${i}`,
        email: `u${i}@e`,
        managedHomePath: `/h/${i}`,
        providerAccountId: `p-${i}`,
        workspaceAccountId: `w-${i}`,
        workspaceLabel: null,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: NOW - 10_000
      }))
      const rows = roster.map(({ id }) => ({
        accountId: id,
        rateLimits: {
          provider: 'codex' as const,
          updatedAt: NOW,
          status: 'ok' as const,
          error: null,
          weekly: null,
          session: { windowMinutes: 300, usedPercent: 70, resetsAt: u, resetDescription: null },
          usageMetadata: {
            readingAccount: { accountId: id, runtime: 'host' as const, wslDistro: null }
          }
        } satisfies ProviderRateLimits
      }))
      const mkCd = (extra?: Record<string, number>) => {
        const raw = Object.fromEntries(
          roster.map(({ id }) => [enc('codex', { kind: 'managed', id }, 'x.w.300')!, u])
        )
        return track({ ...raw, ...extra })
      }
      let tracked = mkCd()
      let s: Partial<S> = {
        automaticAccountSwitching: true,
        codexManagedAccounts: roster,
        activeCodexManagedAccountId: roster[0].id,
        accountCooldowns: { codex: tracked.proxy }
      }
      const svc = {
        cachedUsageRevision: () => rev,
        cachedAccountUsage: () => ((indexes += 1), idxObs(rows[0].rateLimits, rows.slice(1))),
        cachedAntigravityAccounts: () => []
      }
      const recovery = createHostAccountRecovery(
        () => s,
        () => ({}),
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the RateLimitService methods used by createHostAccountRecovery.
          usageRateLimits: () => svc as never,
          onRateLimits: new Set()
        }
      )
      const hold = switchTargetHold(
        'codex',
        () => s,
        () => svc
      )
      const deps = usageLimitAutoContinueSwitchDeps(
        () => s,
        () => svc
      )
      // Expired marks build no usage index at all.
      expect(recovery.activeCooldownKeys('codex', u)).toEqual([])
      expect(indexes).toBe(0)
      // Unchanged reads across N accounts cost 1 index and 1 pass across hold + recovery, and 0 extra passes in reset lookups.
      tracked = mkCd()
      s = { ...s, accountCooldowns: { codex: tracked.proxy } }
      for (const { id } of roster) {
        expect(hold(id, undefined, NOW)).toBe(u)
      }
      for (let i = 0; i < n; i += 1) {
        expect(recovery.readCooldowns('codex', NOW)).toBeDefined()
      }
      expect(recovery.activeCooldownKeys('codex', NOW + 10_000)).toHaveLength(n)
      const unchanged = [indexes, tracked.c.ownKeys]
      for (const { id } of roster) {
        expect(
          deps.earliestSwitchResetAt({ provider: 'codex', launchedAccount: { accountId: id } }, NOW)
        ).toBe(u)
      }
      const afterResetsPasses = tracked.c.ownKeys
      // Changed slot (revision bump) causes a fresh index and pass.
      const idxBeforeSlot = indexes
      rev += 1
      rows[0].rateLimits.updatedAt += 1
      expect(recovery.activeCooldownKeys('codex', NOW)).toHaveLength(n)
      const afterSlot = [indexes - idxBeforeSlot, tracked.c.ownKeys]
      // New mark causes a fresh index and pass.
      const idxBeforeMark = indexes
      tracked = mkCd({ [enc('codex', { kind: 'managed', id: 'acct-extra' }, 'x.w.300')!]: u })
      s = { ...s, accountCooldowns: { codex: tracked.proxy } }
      expect(recovery.activeCooldownKeys('codex', NOW)).toHaveLength(n + 1)
      const afterMark = [indexes - idxBeforeMark, tracked.c.ownKeys]
      // Clock step back causes a fresh index and pass.
      const idxBeforeBack = indexes
      expect(recovery.activeCooldownKeys('codex', NOW - 1)).toHaveLength(n + 1)
      const afterBack = [indexes - idxBeforeBack, tracked.c.ownKeys]
      // Cold limitProjector with active Codex all marks builds one usage index and shares it.
      let projIndexes = 0
      const projCd = track(
        Object.fromEntries(
          roster.map(({ id }) => [enc('codex', { kind: 'managed', id }, 'all')!, u])
        )
      )
      const projS: Partial<S> = { ...s, accountCooldowns: { codex: projCd.proxy } }
      const projSvc = {
        cachedUsageRevision: () => rev,
        cachedAccountUsage: () => ((projIndexes += 1), idxObs(rows[0].rateLimits, rows.slice(1))),
        cachedAntigravityAccounts: () => [],
        onStateChange: () => () => {},
        onUsageChange: () => () => {}
      }
      limitProjector(
        projS,
        projSvc,
        NOW
      )('codex', {
        provider: 'codex',
        label: 'codex',
        after: () => 0,
        idle: () => true,
        stateKey: () => '',
        switch: async () => undefined
      })
      const coldProjector = [projIndexes, projCd.c.ownKeys]
      return {
        unchanged,
        afterResetsPasses,
        afterSlot,
        afterMark,
        afterBack,
        coldProjector
      }
    }
    const expected = {
      unchanged: [1, 1],
      afterResetsPasses: 1,
      afterSlot: [1, 2],
      afterMark: [1, 1],
      afterBack: [1, 2],
      coldProjector: [1, 1]
    }
    expect(run(10)).toEqual(expected)
    expect(run(100)).toEqual(expected)
  })
})
