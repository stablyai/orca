import { describe, expect, it, vi } from 'vitest'
import {
  encodeAccountCooldownKey,
  indexProviderCooldowns
} from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  deriveAccountQuotaDemand,
  evaluatePayerDemand
} from '../../../shared/agent-accounts/next-account-in-order'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { AccountSwitchSettings } from './automatic-account-switch'

// Perf contract for Item 1760 B2: cooldown indexing and demand evaluation scale linearly O(N)
// across N=10 and 10N=100 accounts/marks, with 0 extra reads when auto-switch is OFF or unchanged.
const NOW = 1_800_000_000_000
const HOUR = 3_600_000

function makeFixture(n: number, switchingOn: boolean) {
  const accounts: ClaudeManagedAccount[] = Array.from({ length: n }, (_, i) => ({
    id: `acct-${i}`,
    email: `u${i}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW - 20_000,
    updatedAt: NOW - 10_000,
    lastAuthenticatedAt: NOW - 10_000
  }))
  const cooldowns: Record<string, number> = {}
  for (let i = 0; i < n; i += 1) {
    const k = encodeAccountCooldownKey('claude', { kind: 'managed', id: `acct-${i}` }, 'c.5h')!
    cooldowns[k] = NOW + (i + 1) * 60_000
  }
  const settings: Partial<AccountSwitchSettings> = {
    automaticAccountSwitching: switchingOn,
    activeClaudeManagedAccountId: 'acct-0',
    activeClaudeManagedAccountIdsByRuntime: { host: 'acct-0', wsl: {} },
    claudeManagedAccounts: accounts,
    accountCooldowns: { claude: cooldowns }
  }
  let usageReads = 0
  let lookupReads = 0
  const trackedObs = new Proxy(new Map(), {
    get: (target, prop, receiver) =>
      prop === 'get'
        ? (k: string) => {
            lookupReads += 1
            return target.get(k)
          }
        : Reflect.get(target, prop, receiver)
  })
  const rateLimits = {
    cachedAccountUsage: vi.fn(() => {
      usageReads += 1
      return trackedObs
    }),
    cachedAntigravityAccounts: vi.fn(() => []),
    cachedUsageRevision: vi.fn(() => 1)
  }
  return { settings, accounts, cooldowns, rateLimits, counts: () => ({ usageReads, lookupReads }) }
}

describe('B2 cooldown codec and demand evaluator scale contract (N=10 vs 10N=100)', () => {
  it('performs 0 reads when auto-switch is OFF and scales linearly O(N) with 0 extra reads on cached sweeps', () => {
    const cold: Record<number, { usageReads: number; lookupReads: number }> = {}
    const warm: Record<number, { usageReads: number; lookupReads: number }> = {}
    for (const n of [10, 100]) {
      const off = makeFixture(n, false)
      const offDeps = usageLimitAutoContinueSwitchDeps(
        () => off.settings,
        () => off.rateLimits
      )
      const rec = {
        provider: 'claude',
        options: { model: 'claude-sonnet-4-6' },
        location: { executionHostId: 'local', wslDistro: null },
        launchedAccount: { accountId: 'acct-0' }
      }
      for (let i = 0; i < n; i += 1) {
        expect(offDeps.earliestSwitchResetAt(rec, NOW)).toBeUndefined()
      }
      expect(off.counts()).toEqual({ usageReads: 0, lookupReads: 0 })

      const fx = makeFixture(n, true)
      const deps = usageLimitAutoContinueSwitchDeps(
        () => fx.settings,
        () => fx.rateLimits
      )
      expect(deps.earliestSwitchResetAt(rec, NOW)).toBe(NOW + 120_000)
      cold[n] = fx.counts()
      for (let i = 0; i < n; i += 1) {
        expect(deps.earliestSwitchResetAt(rec, NOW + 100)).toBe(NOW + 120_000)
      }
      warm[n] = fx.counts()
      const fableRec = { ...rec, options: { model: 'claude-fable-4' } }
      expect(deps.earliestSwitchResetAt(fableRec, NOW)).toBe(NOW + 120_000)
      expect(fx.counts().usageReads).toBe(2)

      const tracked = new Map(indexProviderCooldowns('claude', fx.cooldowns))
      const demand = deriveAccountQuotaDemand({ provider: 'claude', model: 'claude-sonnet-4-6' })
      let indexedLookups = 0
      const origGet = tracked.get.bind(tracked)
      tracked.get = (k: string) => {
        indexedLookups += 1
        return origGet(k)
      }
      for (const a of fx.accounts) {
        const payers = [{ kind: 'managed' as const, id: a.id }]
        expect(
          evaluatePayerDemand(demand, null, NOW, { payers, cd: tracked, staleMs: HOUR }).status
        ).toBe('spent')
      }
      expect(indexedLookups).toBe(n)
    }
    expect(cold[10]).toEqual({ usageReads: 1, lookupReads: 9 })
    expect(cold[100]).toEqual({ usageReads: 1, lookupReads: 99 })
    expect(warm[10]).toEqual({ usageReads: 1, lookupReads: 9 })
    expect(warm[100]).toEqual({ usageReads: 1, lookupReads: 99 })
  })
})
