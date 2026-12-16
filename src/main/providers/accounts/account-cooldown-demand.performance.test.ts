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
    ownKeys: (t) => {
      c.ownKeys += 1
      return Reflect.ownKeys(t)
    },
    get: (t, p, r) => {
      c.gets += 1
      return Reflect.get(t, p, r)
    }
  })
  return { proxy, c }
}

describe('B2 scale contract (N=10 vs 10N=100)', () => {
  it('runs 0 reads OFF, 0 roster walks warm, and O(N) lookups on AGY & targetHold sweeps', () => {
    const rec = {
      provider: 'claude',
      options: { model: 'claude-sonnet-4-6' },
      location: { executionHostId: 'local', wslDistro: null },
      launchedAccount: { accountId: 'acct-0' }
    }
    const run = (n: number) => {
      const accts: ClaudeManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `acct-${i}`,
        email: `u${i}@e`,
        authMethod: 'subscription-oauth',
        managedAuthPath: '',
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: NOW - 10_000
      }))
      const maps = vi.spyOn(accts, 'map')
      const obs = new Map()
      const lookups = vi.spyOn(obs, 'get')
      const cachedAccountUsage = vi.fn(() => obs)
      const cd: Record<string, number> = {}
      const agyCd: Record<string, number> = {}
      for (let i = 0; i < n; i += 1) {
        cd[encodeAccountCooldownKey('claude', { kind: 'managed', id: `acct-${i}` }, 'c.5h') ?? ''] =
          NOW + (i + 1) * 60_000
        for (const g of ['gemini', '3p', 'all']) {
          agyCd[`acct-${i}:${g}`] = NOW + 60_000
        }
      }
      const base: Partial<AccountSwitchSettings> = {
        activeClaudeManagedAccountId: 'acct-0',
        activeClaudeManagedAccountIdsByRuntime: { host: 'acct-0', wsl: {} },
        claudeManagedAccounts: accts,
        accountCooldowns: { claude: cd }
      }
      let s: Partial<AccountSwitchSettings> = { ...base, automaticAccountSwitching: false }
      const rl = {
        cachedAccountUsage,
        cachedAntigravityAccounts: () => [],
        cachedUsageRevision: () => 1
      }
      const deps = usageLimitAutoContinueSwitchDeps(
        () => s,
        () => rl
      )
      const snap = () => [
        cachedAccountUsage.mock.calls.length,
        lookups.mock.calls.length,
        maps.mock.calls.length
      ]
      for (let i = 0; i < n; i += 1) {
        expect(deps.earliestSwitchResetAt(rec, NOW)).toBeUndefined()
      }
      const off = snap()
      s = { ...base, automaticAccountSwitching: true }
      expect(deps.earliestSwitchResetAt(rec, NOW)).toBe(NOW + 120_000)
      const cold = snap()
      for (let i = 0; i < n; i += 1) {
        expect(deps.earliestSwitchResetAt(rec, NOW + 100)).toBe(NOW + 120_000)
      }
      const warm = snap()
      const agy = track(agyCd)
      const claude = track(cd)
      const hold = switchTargetHold(
        'claude',
        () => ({ accountCooldowns: { claude: claude.proxy } }),
        () => null
      )
      for (let i = 0; i < n; i += 1) {
        expect(agyCooldownUntil(agy.proxy, `acct-${i}`, 'gemini', NOW)).toBe(NOW + 60_000)
        expect(hold(`acct-${i}`, { provider: 'claude', scope: 'ordinary' }, NOW)).toBe(
          NOW + (i + 1) * 60_000
        )
      }
      return { off, cold, warm, agy: agy.c, hold: claude.c }
    }
    expect(run(10)).toEqual({
      off: [0, 0, 0],
      cold: [1, 9, 0],
      warm: [1, 9, 0],
      agy: { ownKeys: 1, gets: 50 },
      hold: { ownKeys: 0, gets: 10 }
    })
    expect(run(100)).toEqual({
      off: [0, 0, 0],
      cold: [1, 99, 0],
      warm: [1, 99, 0],
      agy: { ownKeys: 1, gets: 500 },
      hold: { ownKeys: 0, gets: 100 }
    })
  })
})
