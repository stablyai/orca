import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import {
  automaticHostPick,
  hostSelectionId
} from '../../../providers/accounts/host-account-mutation-queue'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { manualSoftCapOverrides } from '../../../providers/accounts/manual-soft-cap-override'
import { usageLoginRefusedAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import type { SwitchProvider } from '#shared/agent-accounts/usage-limited-switch'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import type {
  ProviderRateLimits,
  AntigravityAccountUsage
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import * as dE from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { overageCarriesTurns } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  cooldownHolds,
  effectiveProviderCooldowns
} from '#shared/settings/account-fallback-cooldowns'
import { readAccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

type Observations = ReturnType<RateLimitService['cachedAccountUsage']>
const readers = new WeakMap<object, (service: RateLimitService) => Observations | undefined>()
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
  let authById: Map<string, { lastAuthenticatedAt: number; signedOutAt?: number }> | undefined
  let previousRoster: unknown
  type Hold = NonNullable<AutomaticSwitchAdapter['targetHold']>
  const observations = (service: ReturnType<typeof rateLimits>) => {
    if (service && provider !== 'antigravity') {
      const revision = service.cachedUsageRevision()
      if (cached?.service !== service || cached.revision !== revision) {
        cached = { service, revision, observations: service.cachedAccountUsage(provider, true) }
      }
    }
    return service ? cached?.observations : undefined
  }
  const managedReading = (
    selected: string | null,
    service: ReturnType<typeof rateLimits>,
    s: ReturnType<typeof settings>
  ) => {
    const obs = observations(service)
    const reading = obs
      ? getObservedAccountUsage(obs, { accountId: selected, runtime: 'host', wslDistro: null })
      : null
    const roster = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    if (previousRoster !== roster) {
      authById = new Map()
      for (const account of roster ?? []) {
        authById.set(account.id, account)
      }
      previousRoster = roster
    }
    const auth = selected ? authById?.get(selected) : undefined
    return { auth, reading }
  }
  const hold: Hold = (account, group, now, local) => {
    const [service, s] = [rateLimits(), settings()]
    const dIn = (g?: string) => (provider === 'antigravity' ? { group: g } : { model: g })
    const demand =
      typeof group === 'object' ? group : dE.deriveAccountQuotaDemand({ provider, ...dIn(group) })
    const evalHold = (
      selected: string | null,
      reading: ProviderRateLimits | null,
      cd: Readonly<Record<string, number>> | undefined,
      auth?: { lastAuthenticatedAt: number }
    ) => {
      const payers = [codec.hostCooldownPayer(provider, selected)]
      const floor = automaticAccountSwitchAfter(s, provider)
      const rawSoftCap = isAutomaticSwitchingOn(s, provider)
        ? readAccountSoftUsageCap(s, provider, selected)
        : undefined
      const agyCurrent = provider === 'antigravity' ? AGY_HOST_SELECTION.current() : null
      const isManualPick =
        selected !== null &&
        (provider === 'antigravity'
          ? agyCurrent === null || agyCurrent === selected
          : selected === hostSelectionId(provider, s) &&
            automaticHostPick(provider, s) !== selected)
      const manual = manualSoftCapOverrides.resolve({
        provider,
        accountId: selected,
        floor,
        isManualPick,
        cap: rawSoftCap,
        reading,
        now,
        demand
      })
      const o = {
        payers,
        cd,
        staleMs: STALE_THRESHOLD_MS,
        allowOverage: true,
        retainStale: !!auth,
        auth,
        softCap: manual.beforeFloor ? undefined : rawSoftCap,
        suppressedSoftCapWindows: manual.suppressedSoftCapWindows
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
      if (local && typeof group === 'string') {
        const held = cooldownHolds(local, provider, `a.${group}`, agy.reading, now)
        return held ? local.until : undefined
      }
      return evalHold(account, agy.reading, effectiveProviderCooldowns(s, provider, service, now))
    }
    const selected = account === undefined ? (launchAccount?.() ?? null) : account
    const { auth, reading } = managedReading(selected, service, s)
    return evalHold(
      selected,
      reading,
      effectiveProviderCooldowns(s, provider, service, now, cached),
      auth
    )
  }
  readers.set(hold, observations)
  const liveAccount = (id: string | null | undefined, model: string | undefined, now: number) => {
    const s = settings()
    if (provider === 'antigravity' || !isAutomaticSwitchingOn(s, provider)) {
      return
    }
    const selected = automaticHostPick(provider, s)
    if (!selected || selected === id) {
      return
    }
    if (!id) {
      return 'unknown' as const
    }
    const { auth, reading } = managedReading(id, rateLimits(), s)
    const out = Math.max(
      auth?.signedOutAt ?? -Infinity,
      (reading && usageLoginRefusedAt(reading, now)) ?? -Infinity
    )
    if (auth && out < auth.lastAuthenticatedAt) {
      return hold(id, model, now) !== undefined ? ('spent' as const) : ('healthy' as const)
    }
    return 'unknown' as const
  }
  return Object.assign(hold, { liveAccount })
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
