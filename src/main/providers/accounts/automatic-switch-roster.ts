import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { canonicalPath } from './account-recovery-history'
import { claudeRecoveryLogin, resolveCandidateLogin } from './next-account-sign-in'
import type { AccountCandidateSettings } from './next-account-resolution'
import type { ManagedSwitchDeps } from './automatic-switch-adapter'
import { sameAutomaticSwitchSettings, type AccountSwitchSettings } from './automatic-switch-reason'

function latestAccountReading(
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null
) {
  return (
    (observations &&
      getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })) ??
    null
  )
}

type Account = ClaudeManagedAccount | CodexManagedAccount
export function createSwitchRoster({
  provider,
  settings,
  launchEnv,
  observations,
  now
}: {
  provider: OrderedAccountProvider
  settings: AccountCandidateSettings
  launchEnv: NodeJS.ProcessEnv
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
}) {
  const accounts: readonly Account[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(accounts, settings.providerAccountOrder?.[provider])
  const paused = readPausedAccountIds(settings, provider)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  const resolveHome = memoizeStringResult(canonicalPath, 2 * accounts.length + 1)
  const load = async (account: Account) => {
    const login = await resolveCandidateLogin({
      account,
      router,
      launchEnv,
      readClaudeLogin,
      resolveHome,
      now,
      reuseEvidence: false
    })
    const check = login?.checkLogin
    let signedIn: Promise<boolean> | undefined
    return check ? { ...login!, checkLogin: () => (signedIn ??= check()) } : login
  }
  const logins = new Map<string, ReturnType<typeof load>>()
  const readings = new Map<string | null, ReturnType<typeof latestAccountReading>>()
  return {
    ordered,
    paused,
    router,
    resolveHome,
    loginFor(account: Account) {
      const login = logins.get(account.id) ?? load(account)
      logins.set(account.id, login)
      return login
    },
    reading(id: string | null) {
      if (!readings.has(id)) {
        readings.set(id, latestAccountReading(observations, id))
      }
      return readings.get(id) ?? null
    }
  }
}

export function batchRoster(provider: OrderedAccountProvider, deps: ManagedSwitchDeps) {
  let snapshot: AccountSwitchSettings | undefined
  let roster: ReturnType<typeof createSwitchRoster> | undefined
  return (settings: AccountSwitchSettings, launchEnv: NodeJS.ProcessEnv, now: number) => {
    if (
      !snapshot ||
      !roster ||
      !sameAutomaticSwitchSettings(provider, snapshot, settings, deps.lane)
    ) {
      snapshot = settings
      roster = createSwitchRoster({
        provider,
        settings,
        launchEnv,
        now,
        observations: deps.rateLimits?.cachedAccountUsage(provider, true)
      })
    }
    return roster
  }
}
