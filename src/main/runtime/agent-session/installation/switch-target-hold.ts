import type {
  ProviderRateLimits,
  AntigravityAccountUsage
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  deriveAccountQuotaDemand,
  evaluatePayerDemand,
  type AccountQuotaDemand
} from '../../../../shared/agent-accounts/next-account-in-order'
import {
  canonicalCooldownPayerId,
  hostCooldownPayer
} from '../../../../shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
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
  return (
    account: string | null | undefined,
    group: string | AccountQuotaDemand | undefined,
    now: number
  ) => {
    const service = rateLimits()
    const state = settings()
    const cooldowns = state.accountCooldowns?.[provider]
    const demand =
      typeof group === 'object'
        ? group
        : deriveAccountQuotaDemand({
            provider,
            ...(provider === 'antigravity' ? { group } : { model: group || undefined })
          })
    const evalHold = (selected: string | null, reading: ProviderRateLimits | null) => {
      const v = evaluatePayerDemand(demand, reading, now, {
        payers: [hostCooldownPayer(provider, selected)],
        cd: cooldowns,
        staleMs: STALE_THRESHOLD_MS,
        allowOverage: true,
        retainStale: false
      })
      return v.status === 'spent' ? v.freesAt : undefined
    }
    if (provider === 'antigravity') {
      if (!account) {
        return null
      }
      account = canonicalCooldownPayerId('antigravity', account)
      const accounts = service?.cachedAntigravityAccounts()
      if (agy?.accounts !== accounts || agy?.id !== account) {
        agy = {
          accounts,
          id: account,
          reading: accounts?.find((a) => a.accountId === account)?.rateLimits ?? null
        }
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
    return evalHold(selected, reading)
  }
}
