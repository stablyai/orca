import { describe, expect, it, vi } from 'vitest'
import { encodeAccountCooldownKey } from '../../../shared/agent-accounts/account-cooldown-codec'
import { agyCooldownUntil } from '../../antigravity/agy-quota-group'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { AccountSwitchSettings } from './automatic-account-switch'

// Perf contract for Item 1760 B2: cooldown lookups, AGY roster sweep, switchTargetHold sweep,
// and earliestSwitchResetAt scale linearly O(N) at N=10 vs 10N=100, with 0 extra reads when OFF/warm.
const NOW = 1_800_000_000_000
const track = (cd: Record<string, number>) => {
  const c = { ownKeys: 0, gets: 0 }
  const proxy = new Proxy(cd, {
    ownKeys: (t) => ((c.ownKeys += 1), Reflect.ownKeys(t)),
    get: (t, p, r) => ((c.gets += 1), Reflect.get(t, p, r))
  })
  return { proxy, c }
}

describe('B2 scale contract (N=10 vs 10N=100)', () => {
  it('runs 0 reads OFF, 0 roster walks warm, and O(N) lookups on AGY & targetHold sweeps', () => {
    const loc = { executionHostId: 'local', wslDistro: null }
    const rec = {
      provider: 'claude',
      options: { model: 'claude-sonnet-4-6' },
      location: loc,
      launchedAccount: { accountId: 'acct-0' }
    }
    const run = (n: number) => {
      const mkA = (i: number): ClaudeManagedAccount => ({
        id: `acct-${i}`,
        email: `u${i}@e`,
        authMethod: 'subscription-oauth',
        managedAuthPath: '',
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: NOW - 10_000
      })
      const accts = Array.from({ length: n }, (_, i) => mkA(i))
      const [maps, obs] = [vi.spyOn(accts, 'map'), new Map()]
      const [gets, used] = [vi.spyOn(obs, 'get'), vi.fn(() => obs)]
      const [cd, agyCd]: [Record<string, number>, Record<string, number>] = [{}, {}]
      for (let i = 0; i < n; i += 1) {
        const k = encodeAccountCooldownKey('claude', { kind: 'managed', id: `acct-${i}` }, 'c.5h')
        cd[k ?? ''] = NOW + (i + 1) * 60_000
        ;['gemini', '3p', 'all'].forEach((g) => (agyCd[`acct-${i}:${g}`] = NOW + 60_000))
      }
      const rt = { host: 'acct-0', wsl: {} }
      const base: Partial<AccountSwitchSettings> = {
        activeClaudeManagedAccountId: 'acct-0',
        activeClaudeManagedAccountIdsByRuntime: rt,
        claudeManagedAccounts: accts,
        accountCooldowns: { claude: cd }
      }
      let s: Partial<AccountSwitchSettings> = { ...base, automaticAccountSwitching: false }
      const rl = {
        cachedAccountUsage: used,
        cachedAntigravityAccounts: () => [],
        cachedUsageRevision: () => 1
      }
      const [getS, getRl] = [() => s, () => rl]
      const deps = usageLimitAutoContinueSwitchDeps(getS, getRl)
      const snap = () => [used.mock.calls.length, gets.mock.calls.length, maps.mock.calls.length]
      accts.forEach(() => expect(deps.earliestSwitchResetAt(rec, NOW)).toBeUndefined())
      const off = snap()
      s = { ...base, automaticAccountSwitching: true }
      expect(deps.earliestSwitchResetAt(rec, NOW)).toBe(NOW + 120_000)
      const cold = snap()
      accts.forEach(() => expect(deps.earliestSwitchResetAt(rec, NOW + 100)).toBe(NOW + 120_000))
      const warm = snap()
      const [agy, claude] = [track(agyCd), track(cd)]
      const holdS = () => ({ accountCooldowns: { claude: claude.proxy } })
      const hold = switchTargetHold('claude', holdS, () => null)
      const ord = { provider: 'claude' as const, scope: 'ordinary' as const }
      for (let i = 0; i < n; i += 1) {
        expect(agyCooldownUntil(agy.proxy, `acct-${i}`, 'gemini', NOW)).toBe(NOW + 60_000)
        expect(hold(`acct-${i}`, ord, NOW)).toBe(NOW + (i + 1) * 60_000)
      }
      return [off, cold, warm, agy.c.ownKeys, agy.c.gets, claude.c.ownKeys, claude.c.gets]
    }
    expect(run(10)).toEqual([[0, 0, 0], [1, 9, 0], [1, 9, 0], 1, 50, 0, 10])
    expect(run(100)).toEqual([[0, 0, 0], [1, 99, 0], [1, 99, 0], 1, 500, 0, 100])
  })
})
