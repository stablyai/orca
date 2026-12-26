import { describe, expect, it, vi } from 'vitest'
import { encodeAccountCooldownKey as enc } from '../../../shared/agent-accounts/account-cooldown-codec'
import { agyCooldownUntil } from '../../antigravity/accounts/agy-quota-group'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { ClaudeManagedAccount as A } from '../../../shared/agent-accounts/managed-account-types'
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
    expect(run(10)).toEqual([[0, 0, 0], [1, 9, 0], [1, 9, 0], 1, 50, 1, 21])
    expect(run(100)).toEqual([[0, 0, 0], [1, 99, 0], [1, 99, 0], 1, 500, 1, 201])
  })
})
