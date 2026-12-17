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
        service: ReturnType<typeof rateLimits>
        revision: number
        observations: ReturnType<RateLimitService['cachedAccountUsage']>
      }
    | undefined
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
    let reading: ProviderRateLimits | null = null
    if (service) {
      const revision = service.cachedUsageRevision()
      if (cached?.service !== service || cached.revision !== revision) {
        cached = { service, revision, observations: service.cachedAccountUsage(provider, true) }
      }
      reading = getObservedAccountUsage(cached.observations, {
        accountId: selected,
        runtime: 'host',
        wslDistro: null
      })
    }
    const obs = service ? cached?.observations : undefined
    if (!eff || eff.raw !== raw || eff.fb !== fb || eff.obs !== obs) {
      const cd = obs ? effectiveProviderCooldowns(s, provider, obs, -Infinity) : raw
      eff = { raw, fb, obs, cd }
    }
    const roster = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    const auth = roster?.find((a) => a.id === selected)
    return evalHold(selected, reading, eff.cd, auth)
  }
}
