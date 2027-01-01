import { describe, expect, it, vi } from 'vitest'
import { encodeAccountCooldownKey as enc } from '#shared/agent-accounts/account-cooldown-codec'
import { indexAccountUsageObservations as idxObs } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { createCodexAccountRecord } from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { createHostAccountRecovery } from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { agyCooldownUntil } from '../../antigravity/accounts/agy-quota-group'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { limitProjector } from '../../runtime/terminal/recovery/terminal-limit-eligibility'
import type { ClaudeManagedAccount as A } from '#shared/agent-accounts/managed-account-types'
import type { AccountSwitchSettings as S } from './automatic-account-switch'
import { makeReading } from './automatic-switch.test-fixture'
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

  it('shares one filtered result per usage revision, mark map and clock direction', () => {
    const run = (n: number) => {
      const u = NOW + 3_600_000
      const ids = Array.from({ length: n }, (_, i) => `acct-${i}`)
      let [rev, indexes] = [1, 0]
      const at = { session: [100, u] as const, updatedAt: NOW }
      const rows = ids.map((id) => ({ accountId: id, rateLimits: makeReading('codex', id, at) }))
      const service = {
        cachedUsageRevision: () => rev,
        cachedAccountUsage: () => ((indexes += 1), idxObs(null, rows)),
        cachedAntigravityAccounts: () => [],
        onStateChange: () => () => {},
        onUsageChange: () => () => {}
      }
      const marks = (bucket: string, names = ids) =>
        track(Object.fromEntries(names.map((id) => [`v1:m:${id}:${bucket}`, u])))
      const settings = (codex: Record<string, number>): Partial<S> => ({
        automaticAccountSwitching: true,
        codexManagedAccounts: ids.map((id) => createCodexAccountRecord(id, id, id, `/h/${id}`)),
        activeCodexManagedAccountId: ids[0],
        accountCooldowns: { codex }
      })
      let tracked = marks('x.w.300')
      let s = settings(tracked.proxy)
      const [getS, getRl] = [() => s, () => service]
      const recovery = createHostAccountRecovery(getS, () => ({}), {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the RateLimitService methods used by createHostAccountRecovery.
        usageRateLimits: () => service as never,
        onRateLimits: new Set()
      })
      const hold = switchTargetHold('codex', getS, getRl)
      const deps = usageLimitAutoContinueSwitchDeps(getS, getRl)
      const cost = (read: () => void) => {
        const before = [indexes, tracked.c.ownKeys]
        read()
        return [indexes - before[0], tracked.c.ownKeys - before[1]]
      }
      const active = (at: number, count: number) => () =>
        expect(recovery.activeCooldownKeys('codex', at)).toHaveLength(count)
      const [expiredIndexes] = cost(active(u, 0))
      const unchanged = cost(() => {
        for (const id of ids) {
          expect(hold(id, undefined, NOW)).toBe(u)
          expect(recovery.readCooldowns('codex', NOW)).toBeDefined()
        }
        active(NOW + 10_000, n)()
      })
      const [, resetPasses] = cost(() => {
        for (const accountId of ids) {
          const stopped = { provider: 'codex', launchedAccount: { accountId } }
          expect(deps.earliestSwitchResetAt(stopped, NOW)).toBe(u)
        }
      })
      rev += 1
      const newRevision = cost(active(NOW, n))
      tracked = marks('x.w.300', [...ids, 'extra'])
      s = settings(tracked.proxy)
      const newMark = cost(active(NOW, n + 1))
      const clockBack = cost(active(NOW - 1, n + 1))
      tracked = marks('all')
      const projector = cost(() => {
        const project = limitProjector(settings(tracked.proxy), service, NOW)
        const [idle, stateKey] = [() => true, () => '']
        const adapter = { label: 'codex', after: () => 0, idle, stateKey }
        project('codex', { provider: 'codex', ...adapter, switch: async () => undefined })
      })
      return [expiredIndexes, resetPasses, unchanged, newRevision, newMark, clockBack, projector]
    }
    const once = [1, 1]
    const expected = [0, 0, once, once, once, once, once]
    expect(run(10)).toEqual(expected)
    expect(run(100)).toEqual(expected)
  })

  it('caches expired-only cooldown maps in the shared cache across monotonic calls', () => {
    const run = (n: number) => {
      const ids = Array.from({ length: n }, (_, i) => `acct-${i}`)
      const expired = NOW - 1_000
      let agyListReads = 0
      const accounts = ids.map((accountId) => ({
        accountId,
        email: `${accountId}@e`,
        active: false,
        rateLimits: null
      }))
      const service = {
        cachedUsageRevision: () => 1,
        cachedAccountUsage: () => new Map(),
        cachedAntigravityAccounts: () => ((agyListReads += 1), accounts)
      }
      const tracked = track(Object.fromEntries(ids.map((id) => [`v1:m:${id}:a.gemini`, expired])))
      const s: Partial<S> = {
        automaticAccountSwitching: true,
        accountCooldowns: { antigravity: tracked.proxy }
      }
      const hold = switchTargetHold(
        'antigravity',
        () => s,
        () => service
      )
      for (let i = 0; i < n; i += 1) {
        expect(hold(ids[0], 'gemini', NOW + i * 60_000)).toBeUndefined()
      }
      const forward = [tracked.c.ownKeys, tracked.c.gets, agyListReads]
      expect(hold(ids[0], 'gemini', expired - 1_000)).toBe(expired)
      return forward
    }
    expect(run(10)).toEqual([1, 10, 10])
    expect(run(100)).toEqual([1, 100, 100])
  })
})
