import * as order from '#shared/agent-accounts/provider-account-order'
import { evaluatePayerDemand } from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { effectiveProviderCooldowns } from '#shared/settings/account-fallback-cooldowns'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { automaticHostPick } from '../../../providers/accounts/host-account-mutation-queue'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import * as readings from '../../../providers/accounts/next-account-resolution'
import { trackAutomaticAccountSwitchAttempt as track } from '../../../telemetry/automatic-account-switch-telemetry'
import type { AccountRecoveryOptions } from './account-recovery-turn-feed'
const HOLD_MS = 5 * 3_600_000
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
  function returnCandidates(p: P) {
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
    return { s, current, rows, end }
  }
  function plan(p: P, now: number) {
    const candidates = returnCandidates(p)
    if (!candidates) {
      return
    }
    const { s, current, rows, end } = candidates
    const paused = readPausedAccountIds(s, p),
      obs = options.rateLimitsSource?.usageRateLimits()?.cachedAccountUsage(p, true)
    const marks = codec.indexProviderCooldowns(p, s.accountCooldowns?.[p])
    const effective = effectiveProviderCooldowns(s, p, obs, now)
    let next = Infinity
    for (const a of rows.slice(0, end)) {
      const { id, lastAuthenticatedAt: login } = a
      const prior = s.accountReturnChecks?.[p]?.[id]
      const returned = prior?.returned ?? -Infinity
      const r = readings.latestAccountReading(obs, id)
      const out = (a.signedOutAt ?? -1) >= login || readings.usageRejectsLogin(r, a)
      if (out || switchDestinationBlock(a, paused)) {
        continue
      }
      const limits = marks.get(codec.cooldownPayerMapKey({ kind: 'managed', id })) ?? []
      const guesses = s.accountFallbackCooldowns?.[p]
      const known = limits.filter((m) => guesses?.[m.key] !== m.until).map((m) => m.until)
      // A spent window with no date still vetoes an older reset, even after the reading ages.
      const opts = { auth: a, staleMs: Infinity }
      const valid = r?.provider === p && r.updatedAt >= login && r.updatedAt <= now ? r : null
      // A failed refresh can retain full windows, but cannot establish room.
      const windows = valid?.status === 'error' ? { ...valid, status: 'ok' as const } : valid
      const v = evaluatePayerDemand({ provider: p, scope: 'all' }, windows, now, opts)
      const active = limits.some((m) => m.until > now && effective?.[m.key] === m.until)
      const reset = Math.max(0, ...known)
      const at = Math.max(reset, v.freesAt ?? 0, returned + HOLD_MS)
      const freed = reset !== prior?.reset && reset <= now && reset > Math.max(login, returned)
      const fresh =
        valid?.status === 'ok' && v.status === 'room' && now - valid.updatedAt < 30 * 60_000
      if (!active && v.status !== 'spent' && now >= returned + HOLD_MS && (freed || fresh)) {
        return { id, current, reset }
      }
      next = reset && reset !== prior?.reset && at > now ? Math.min(next, at) : next
    }
    return { next }
  }
  async function run(p: P, armOnly: boolean, onward = false): Promise<void> {
    clearTimeout(timers.get(p))
    const now = Date.now()
    const { next = Infinity, id, current, reset } = plan(p, now) ?? {}
    if (next - now <= 2_147_483_647) {
      timers.set(p, setTimeout(() => sweep(p), next - now).unref())
    }
    const lane = options.selection?.(p)
    if (armOnly || !id || !lane?.accountMutationIdle()) {
      return
    }
    // A login refused before commit must not be retried on every usage change.
    const hold = () => {
      const checks = settings().accountReturnChecks
      const row = { returned: Date.now(), reset }
      save({ accountReturnChecks: { ...checks, [p]: { ...checks?.[p], [id]: row } } })
    }
    let reached = false
    const commit = (idle: () => boolean) => {
      reached = true
      const latest = plan(p, Date.now())
      if (!idle() || !options.selection?.(p) || latest?.id !== id || latest.current !== current) {
        throw new Error('Account return superseded')
      }
      hold()
    }
    const selected = await lane.selectHostAccountIfIdle(id, commit).catch(async () => {
      if (!reached) {
        hold()
        if (!onward) {
          await run(p, false, true)
        }
      }
    })
    if (selected) {
      const event = { provider: p, surface: 'host', runtime: 'local', trigger: 'return' } as const
      track({ ...event, outcome: 'moved', onward: false, hop: 0 })
    }
  }
  const sweep = (p: P, armOnly = false) => void run(p, armOnly).catch(() => {})
  const arm = () => order.ORDERED_ACCOUNT_PROVIDERS.forEach((p) => sweep(p, true))
  const dispose = () => void ((disposed = true), timers.forEach(clearTimeout))
  return { sweep, arm, dispose }
}
