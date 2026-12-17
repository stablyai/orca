import type {
  ProviderRateLimits,
  AntigravityAccountUsage
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { overageCarriesTurns } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { cooldownHolds } from '../../../../shared/settings/account-fallback-cooldowns'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import { agyGroupSpentUntil, agyCooldownUntil } from '../../../antigravity/agy-quota-group'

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
  return (account: string | null | undefined, group: string | undefined, now: number) => {
    const service = rateLimits()
    const state = settings()
    const cooldowns = state.accountCooldowns?.[provider]
    if (provider === 'antigravity') {
      if (!account) {
        return null
      }
      account = account.replace(/^auth:oauth-business:(?!boot:)/, '')
      const quota = group === 'gemini' || group === '3p' ? group : 'all'
      const accounts = service?.cachedAntigravityAccounts()
      if (agy?.accounts !== accounts || agy?.id !== account) {
        agy = {
          accounts,
          id: account,
          reading: accounts?.find((a) => a.accountId === account)?.rateLimits ?? null
        }
      }
      const spent = agyGroupSpentUntil(agy.reading, quota, now, STALE_THRESHOLD_MS)
      const cooldown = agyCooldownUntil(cooldowns, account, quota, now)
      return typeof spent === 'number'
        ? Math.max(spent, cooldown ?? 0)
        : spent === null
          ? null
          : cooldown
    }
    const selected = account === undefined ? (launchAccount?.() ?? null) : account
    const key = hostCooldownAccountKey(provider, selected)
    let until = cooldowns?.[key]
    if (service) {
      const revision = service.cachedUsageRevision()
      if (cached?.service !== service || cached.revision !== revision) {
        cached = { service, revision, observations: service.cachedAccountUsage(provider, true) }
      }
      const reading = getObservedAccountUsage(cached.observations, {
        accountId: selected,
        runtime: 'host',
        wslDistro: null
      })
      if (!cooldownHolds(state, provider, key, reading, now)) {
        until = undefined
      }
      if (
        reading &&
        !overageCarriesTurns(reading.extraUsage) &&
        now - reading.updatedAt <= STALE_THRESHOLD_MS
      ) {
        const spent = subscriptionSpentUntil(reading, undefined, now)
        if (spent !== undefined) {
          return spent === null ? null : Math.max(spent, until ?? 0)
        }
      }
    }
    return until !== undefined && until > now ? until : undefined
  }
}
