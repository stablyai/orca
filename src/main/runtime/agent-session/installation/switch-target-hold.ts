import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  ProviderRateLimits,
  AntigravityAccountUsage
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as dE from '../../../../shared/agent-accounts/next-account-in-order'
import * as codec from '../../../../shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { effectiveProviderCooldowns } from '../../../../shared/settings/account-fallback-cooldowns'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

type Service = Pick<
  RateLimitService,
  'cachedAccountUsage' | 'cachedAntigravityAccounts' | 'cachedUsageRevision'
>
type Observations = ReturnType<Service['cachedAccountUsage']>
const usage = new WeakMap<
  Service,
  { revision: number; claude?: Observations; codex?: Observations }
>()

function switchUsage(service: Service, provider: 'claude' | 'codex') {
  const revision = service.cachedUsageRevision()
  let cached = usage.get(service)
  if (!cached || cached.revision !== revision) {
    cached = { revision }
    usage.set(service, cached)
  }
  return (cached[provider] ??= service.cachedAccountUsage(provider, true))
}

export function switchTargetHold(
  provider: 'claude' | 'codex' | 'antigravity',
  settings: () => Partial<AccountSwitchSettings>,
  rateLimits: () => Service | null,
  launchAccount?: () => string | null
) {
  let agy:
    | {
        accounts: readonly AntigravityAccountUsage[] | undefined
        id: string
        reading: ProviderRateLimits | null
      }
    | undefined
  let authById: Map<string, { lastAuthenticatedAt: number }> | undefined
  let previousRoster: unknown
  type CM = codec.CooldownMap
  type Grp = string | dE.AccountQuotaDemand | undefined
  let eff: { raw?: CM; fb?: CM; obs?: unknown; cd?: CM } | undefined
  return (account: string | null | undefined, group: Grp, now: number) => {
    const [service, s] = [rateLimits(), settings()]
    const [raw, fb] = [s.accountCooldowns?.[provider], s.accountFallbackCooldowns?.[provider]]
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
    const obs = service ? switchUsage(service, provider) : undefined
    const reading = obs
      ? getObservedAccountUsage(obs, { accountId: selected, runtime: 'host', wslDistro: null })
      : null
    if (!eff || eff.raw !== raw || eff.fb !== fb || eff.obs !== obs) {
      const cd = obs ? effectiveProviderCooldowns(s, provider, obs, -Infinity) : raw
      eff = { raw, fb, obs, cd }
    }
    const roster = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    if (previousRoster !== roster) {
      authById = new Map<string, { lastAuthenticatedAt: number }>()
      for (const account of roster ?? []) {
        authById.set(account.id, account)
      }
      previousRoster = roster
    }
    const auth = selected ? authById?.get(selected) : undefined
    return evalHold(selected, reading, eff.cd, auth)
  }
}

export async function selectedAccountRoom(
  service: RateLimitService,
  provider: 'claude' | 'codex' | 'antigravity',
  accountId: string | null,
  current: () => boolean
) {
  const read = () =>
    provider === 'antigravity'
      ? service.cachedAntigravityAccounts()?.find((a) => a.accountId === accountId)?.rateLimits
      : getObservedAccountUsage(switchUsage(service, provider), {
          accountId,
          runtime: 'host',
          wslDistro: null
        })
  let revision = service.cachedUsageRevision()
  let reading = read()
  const fresh = () => {
    if (revision !== service.cachedUsageRevision()) {
      revision = service.cachedUsageRevision()
      reading = read()
    }
    return reading?.status === 'ok' && Date.now() - reading.updatedAt <= STALE_THRESHOLD_MS
  }
  if (!fresh()) {
    const { promise, resolve } = Promise.withResolvers<void>()
    const off = service.onUsageRevision(() => {
      if (!current() || fresh()) {
        resolve()
      }
    })
    await withTimeoutResult(promise, 10_000).finally(off)
  }
  return (demand: dE.AccountQuotaDemand, now: number) =>
    fresh() &&
    dE.evaluatePayerDemand(demand, reading, now, { staleMs: STALE_THRESHOLD_MS }).status === 'room'
}
