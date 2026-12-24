import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { hostSelectionId } from './host-account-mutation-queue'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { resolveNextHostAccount, type AccountCandidateSettings } from './next-account-resolution'

export type NextAccountBelowLimitSettings = AccountCandidateSettings &
  Parameters<typeof hostSelectionId>[1] &
  Partial<Pick<GlobalSettings, 'accountCooldowns'>>

export function nextClaudeAccountBelowLimit(
  settings: NextAccountBelowLimitSettings,
  usage: Partial<Pick<RateLimitService, 'cachedAccountUsage'>>,
  eligibleAccountIds: readonly string[]
): Promise<string | null> {
  return selectNextClaudeAccountBelowLimit({
    settings,
    observations:
      usage.cachedAccountUsage?.('claude', true) ??
      indexAccountUsageObservations<ProviderRateLimits>(null, []),
    eligibleAccountIds,
    launchEnv: process.env,
    now: Date.now()
  })
}

/** The host Claude account to move to among those the caller found below the usage threshold,
 *  chosen as after a usage-limit stop: saved order, skipping paused, cooling and signed-out ones. */
export async function selectNextClaudeAccountBelowLimit(input: {
  settings: NextAccountBelowLimitSettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']>
  eligibleAccountIds: readonly string[]
  launchEnv: NodeJS.ProcessEnv
  now: number
}): Promise<string | null> {
  const { settings, launchEnv } = input
  // An API key or provider override means no saved subscription account is in use.
  if (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim())) {
    return null
  }
  const activeId = hostSelectionId('claude', settings)
  const accounts = settings.claudeManagedAccounts ?? []
  const active = accounts.find((account) => account.id === activeId)
  const router = getClaudeProfileRouter()
  const login = active && router ? await claudeRecoveryLogin(router, launchEnv)(active) : undefined
  const eligible = new Set(input.eligibleAccountIds)
  const next = await resolveNextHostAccount({
    provider: 'claude',
    settings: {
      ...settings,
      // The selected account stays listed: the saved order continues from it.
      claudeManagedAccounts: accounts.filter(
        (account) => account.id === activeId || eligible.has(account.id)
      )
    },
    observations: input.observations,
    cooldowns: settings.accountCooldowns?.claude,
    launchEnv,
    activeAccount: {
      id: activeId,
      home: login?.home ?? active?.managedAuthPath ?? '',
      coveredBySystemDefault: login?.covered
    },
    affectedChats: [],
    skipHistoryCheck: true,
    now: input.now
  })
  return 'candidate' in next ? next.candidate.id : null
}
