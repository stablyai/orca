import * as order from '#shared/agent-accounts/provider-account-order'
import { evaluatePayerDemand } from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { automaticHostPick } from '../../../providers/accounts/host-account-mutation-queue'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import * as readings from '../../../providers/accounts/next-account-resolution'
import { trackAutomaticAccountSwitchAttempt as track } from '../../../telemetry/automatic-account-switch-telemetry'
import type { AccountRecoveryOptions } from './account-recovery-turn-feed'
type P = order.OrderedAccountProvider
type Lane = {
  accountMutationIdle(): boolean
  selectHostAccountIfIdle(id: string, check: (idle: () => boolean) => void): Promise<unknown>
}
export type Selection = (p: P) => Lane | undefined
type Settings = Partial<AccountSwitchSettings>
export function higherAccountReturn(
  settings: () => Settings,
  save: (s: Pick<Settings, 'accountReturnChecks'>) => void,
  options: AccountRecoveryOptions
) {
  const timers = new Map<P, NodeJS.Timeout>()
  let disposed = false
  const usage = () => options.rateLimitsSource?.usageRateLimits()
  function plan(p: P, now: number) {
    const s = settings(),
      current = automaticHostPick(p, s)
    if (!current || !s.automaticAccountSwitching || disposed || options.isNonSubscription?.(p)) {
      return
    }
    const accounts = p === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    const ids = s.providerAccountOrder?.[p]
    const rows = order.normalizeProviderAccountOrder([...(accounts ?? [])], ids)
    const end = rows.findIndex((a) => a.id === current)
    if (end < 1) {
      return
    }
    const paused = readPausedAccountIds(s, p),
      obs = usage()?.cachedAccountUsage(p, true)
    const marks = codec.indexProviderCooldowns(p, s.accountCooldowns?.[p])
    let next: { id: string; at: number } | undefined
    for (const a of rows.slice(0, end)) {
      const { id, lastAuthenticatedAt: login } = a
      const prev = s.accountReturnChecks?.[p]?.[id]
      const r = readings.latestAccountReading(obs, id)
      const out = (a.signedOutAt ?? -1) >= login || readings.usageRejectsLogin(r, a)
      const recent = now - (prev?.returned ?? -Infinity) < 5 * 3_600_000
      if (out || recent || switchDestinationBlock(a, paused)) {
        continue
      }
      const limits = marks.get(codec.cooldownPayerMapKey({ kind: 'managed', id })) ?? []
      const guesses = s.accountFallbackCooldowns?.[p]
      const known = limits.filter((m) => guesses?.[m.key] !== m.until)
      const reset = Math.max(0, ...known.map((m) => m.until))
      const since = Math.max(login, prev?.read ?? 0, r && r.updatedAt <= now ? r.updatedAt : 0)
      if (reset > since && (!next || reset < next.at)) {
        next = { id, at: reset }
      }
      const blocked = limits.some((m) => m.until > now)
      const floor = Math.max(login, reset)
      if (blocked || r?.provider !== p || r.updatedAt > now || r.updatedAt < floor) {
        continue
      }
      const demand = { provider: p, scope: 'all' as const }
      const opts = { auth: a, staleMs: 30 * 60_000 - 1 }
      if (evaluatePayerDemand(demand, r, now, opts).status === 'room') {
        return { id, current }
      }
    }
    return { next }
  }
  function note(p: P, id: string, patch: { read?: number; returned?: number }) {
    const checks = settings().accountReturnChecks,
      prior = checks?.[p]
    const updated = { ...prior, [id]: { ...prior?.[id], ...patch } }
    save({ accountReturnChecks: { ...checks, [p]: updated } })
  }
  async function run(p: P, armOnly: boolean) {
    clearTimeout(timers.get(p))
    const now = Date.now()
    const { next, id, current } = plan(p, now) ?? {}
    const delay = (next?.at ?? 0) - now
    if (delay > 0 && delay <= 2_147_483_647) {
      timers.set(p, setTimeout(() => sweep(p), delay).unref())
    }
    const lane = options.selection?.(p)
    if (armOnly || delay > 0 || !lane?.accountMutationIdle()) {
      return
    }
    if (next) {
      note(p, next.id, { read: next.at })
      return p === 'claude'
        ? usage()?.fetchInactiveClaudeAccountsOnOpen(false, false, next.id)
        : usage()?.fetchInactiveCodexAccountsOnOpen(false, next.id)
    }
    if (id) {
      const commit = (idle: () => boolean) => {
        const latest = plan(p, Date.now())
        if (!idle() || !options.selection?.(p) || latest?.id !== id || latest.current !== current) {
          throw new Error('Account return superseded')
        }
        note(p, id, { returned: Date.now() })
      }
      if (await lane.selectHostAccountIfIdle(id, commit)) {
        const event = { provider: p, surface: 'host', runtime: 'local', trigger: 'return' } as const
        track({ ...event, outcome: 'moved', onward: false, hop: 0 })
      }
    }
  }
  const sweep = (p: P, armOnly = false) => void run(p, armOnly).catch(() => {})
  const arm = () => order.ORDERED_ACCOUNT_PROVIDERS.forEach((p) => sweep(p, true))
  const dispose = () => void ((disposed = true), timers.forEach(clearTimeout))
  return { sweep, arm, dispose }
}
