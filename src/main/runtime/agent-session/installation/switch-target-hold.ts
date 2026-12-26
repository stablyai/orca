import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { automaticAccountSwitchAfter } from '../../../../shared/settings/host-owned-settings'
import { withoutResetWindows } from '../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { cutMarks } from '../../../providers/accounts/automatic-switch-adapter'
import { stoppingWindowRecovered } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import type { HostUsageLimitCut } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { SwitchProvider } from '../../../../shared/agent-accounts/usage-limited-switch'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  ProviderRateLimits,
  AntigravityAccountUsage
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as dE from '../../../../shared/agent-accounts/next-account-in-order'
import * as codec from '../../../../shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { overageCarriesTurns } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  effectiveProviderCooldowns,
  isRenewed
} from '../../../../shared/settings/account-fallback-cooldowns'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

type Observations = ReturnType<RateLimitService['cachedAccountUsage']>
const readers = new WeakMap<object, (service: RateLimitService) => Observations | undefined>()
type Refusals = HostUsageLimitCut['refused']
export function standingRefusals(
  refused: Refusals,
  now: number,
  p: SwitchProvider,
  s: Partial<AccountSwitchSettings>,
  obs?: Observations
) {
  const result = new Map<string | null, number>()
  if (!refused || p === 'antigravity') {
    return result
  }
  const after = automaticAccountSwitchAfter(s, p)
  const receipts = s.automaticAccountSwitchHandledCuts?.[p] ?? []
  for (const cut of refused) {
    const { id, turnEndedAt } = cut
    const resetsAt = codec.effectiveCutCooldownResetAt(cut, now)
    if (turnEndedAt <= after || resetsAt <= now) {
      continue
    }
    const slot = { accountId: id, runtime: 'host' as const, wslDistro: null }
    const r = obs && getObservedAccountUsage(obs, slot)
    const fresh =
      r?.status === 'ok' && r.updatedAt > turnEndedAt && r.usageMetadata?.source !== 'live-session'
    const current = fresh && withoutResetWindows(r, now)
    if (current && stoppingWindowRecovered({ ...cut, resetsAt }, current, true)) {
      continue
    }
    const payer = codec.hostCooldownPayer(p, id)!
    const { explicit, guessed } = cutMarks(p, payer, cut, now, receipts)
    const renewed = ([key, end]: [string, number]) => fresh && isRenewed(s, p, key, end, r, now)
    if (Object.keys(guessed).length || !Object.entries(explicit).every(renewed)) {
      result.set(id, Math.max(result.get(id) ?? 0, resetsAt))
    }
  }
  return result
}

export function switchTargetHold(
  provider: 'claude' | 'codex' | 'antigravity',
  settings: () => Partial<AccountSwitchSettings>,
  rateLimits: () => Pick<
    RateLimitService,
    'cachedAccountUsage' | 'cachedAntigravityAccounts' | 'cachedUsageRevision'
  > | null,
  launchAccount?: () => string | null
) {
  let agy:
    | {
        accounts: readonly AntigravityAccountUsage[] | undefined
        id: string
        reading: ProviderRateLimits | null
      }
    | undefined
  let cached:
    | {
        service: NonNullable<ReturnType<typeof rateLimits>>
        revision: number
        observations: ReturnType<RateLimitService['cachedAccountUsage']>
      }
    | undefined
  let authById: Map<string, { lastAuthenticatedAt: number }> | undefined
  let previousRoster: unknown
  type Grp = string | dE.AccountQuotaDemand | undefined
  const observations = (service: ReturnType<typeof rateLimits>) => {
    if (service && provider !== 'antigravity') {
      const revision = service.cachedUsageRevision()
      if (cached?.service !== service || cached.revision !== revision) {
        cached = { service, revision, observations: service.cachedAccountUsage(provider, true) }
      }
    }
    return service ? cached?.observations : undefined
  }
  const standing = (refused: Refusals, now: number) =>
    standingRefusals(refused, now, provider, settings(), observations(rateLimits()))
  const hold = (
    account: string | null | undefined,
    group: Grp,
    now: number,
    refused?: Refusals,
    source?: string | null
  ): number | null | undefined => {
    const [service, s] = [rateLimits(), settings()]
    const raw = s.accountCooldowns?.[provider]
    const dIn = (g?: string) => (provider === 'antigravity' ? { group: g } : { model: g })
    const demand =
      typeof group === 'object' ? group : dE.deriveAccountQuotaDemand({ provider, ...dIn(group) })
    const evalHold = (
      selected: string | null,
      reading: ProviderRateLimits | null,
      cd = raw,
      auth?: { lastAuthenticatedAt: number }
    ) => {
      const payers = [codec.hostCooldownPayer(provider, selected)]
      const o = {
        payers,
        cd,
        staleMs: STALE_THRESHOLD_MS,
        allowOverage: true,
        retainStale: !!auth,
        auth
      }
      const v = dE.evaluatePayerDemand(demand, reading, now, o)
      return v.status === 'spent' ? v.freesAt : undefined
    }
    if (provider === 'antigravity') {
      if (!account) {
        return null
      }
      account = codec.canonicalCooldownPayerId('antigravity', account)
      const accounts = service?.cachedAntigravityAccounts()
      if (agy?.accounts !== accounts || agy?.id !== account) {
        const reading = accounts?.find((a) => a.accountId === account)?.rateLimits ?? null
        agy = { accounts, id: account, reading }
      }
      return evalHold(account, agy.reading)
    }
    const selected = account === undefined ? (launchAccount?.() ?? null) : account
    const obs = observations(service)
    const reading = obs
      ? getObservedAccountUsage(obs, { accountId: selected, runtime: 'host', wslDistro: null })
      : null
    const roster = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    const until = refused && standing(refused, now).get(selected)
    if (until) {
      const paused = readPausedAccountIds(s, provider)
      const other =
        source !== undefined &&
        roster?.some(
          (a) =>
            a.id !== source &&
            a.id !== selected &&
            !switchDestinationBlock(a, paused) &&
            !(a.signedOutAt && a.lastAuthenticatedAt <= a.signedOutAt) &&
            hold(a.id, group, now, refused) === undefined
        )
      if (!other) {
        return until
      }
    }
    if (previousRoster !== roster) {
      authById = new Map<string, { lastAuthenticatedAt: number }>()
      for (const account of roster ?? []) {
        authById.set(account.id, account)
      }
      previousRoster = roster
    }
    const auth = selected ? authById?.get(selected) : undefined
    return evalHold(
      selected,
      reading,
      effectiveProviderCooldowns(s, provider, service, now, cached),
      auth
    )
  }
  readers.set(hold, observations)
  return Object.assign(hold, { standing })
}

export async function selectedAccountRoom(
  service: RateLimitService,
  { provider, accountId }: { provider: SwitchProvider; accountId: string | null },
  current: () => boolean,
  hold?: object
) {
  const account = { accountId, runtime: 'host' as const, wslDistro: null }
  const read = () =>
    provider === 'antigravity'
      ? service.cachedAntigravityAccounts()?.find((a) => a.accountId === accountId)?.rateLimits
      : getObservedAccountUsage(
          (hold && readers.get(hold)?.(service)) ?? service.cachedAccountUsage(provider, true),
          account
        )
  let revision = service.cachedUsageRevision()
  let reading = read()
  const fresh = () => {
    if (revision !== service.cachedUsageRevision()) {
      revision = service.cachedUsageRevision()
      reading = read()
    }
    return reading?.status === 'ok' && Date.now() - reading.updatedAt <= STALE_THRESHOLD_MS
  }
  const ready = () => {
    if (!fresh() || !reading) {
      return false
    }
    const { updatedAt, session, weekly, monthly, fableWeekly, buckets, extraUsage } = reading
    if (overageCarriesTurns(extraUsage)) {
      return true
    }
    const now = Date.now()
    const windows =
      provider === 'antigravity' ? (buckets ?? []) : [session, weekly, monthly, fableWeekly]
    // A spent window that reset since this reading needs the selection's refreshed usage.
    return !windows.some(
      (window) =>
        window &&
        window.usedPercent >= 100 &&
        window.resetsAt !== null &&
        updatedAt < window.resetsAt &&
        window.resetsAt <= now
    )
  }
  if (!ready()) {
    const { promise, resolve } = Promise.withResolvers<void>()
    const off = service.onUsageRevision(() => {
      if (!current() || ready()) {
        resolve()
      }
    })
    await withTimeoutResult(promise, 10_000).finally(off)
  }
  return (demand: dE.AccountQuotaDemand, now: number) =>
    fresh() &&
    dE.evaluatePayerDemand(demand, reading, now, { staleMs: STALE_THRESHOLD_MS }).status === 'room'
}
