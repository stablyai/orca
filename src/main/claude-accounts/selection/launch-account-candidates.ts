import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getSelectedClaudeAccountIdForTarget } from './runtime-selection'

export type LaunchAccountCandidate = {
  id: string
  email: string
  current: boolean
  usage?: {
    readAt: number
    fiveHour: { usedPercent: number; resetsAt: number | null } | null
    sevenDay: { usedPercent: number; resetsAt: number | null } | null
  }
}

const windowOf = (window: RateLimitWindow | null) =>
  window ? { usedPercent: window.usedPercent, resetsAt: window.resetsAt } : null

function usageOf(limits: ProviderRateLimits | null | undefined): LaunchAccountCandidate['usage'] {
  if (!limits || limits.updatedAt <= 0 || (!limits.session && !limits.weekly)) {
    return undefined
  }
  return {
    readAt: limits.updatedAt,
    fiveHour: windowOf(limits.session),
    sevenDay: windowOf(limits.weekly)
  }
}

/**
 * The saved Claude accounts as a plugin sees them at launch, each with the last usage reading Orca
 * already holds. Read-only: nothing here starts a fetch. An account with no reading has no `usage`.
 */
export function launchAccountCandidates(
  accounts: readonly ClaudeManagedAccount[],
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >,
  state: Pick<RateLimitState, 'claude' | 'inactiveClaudeAccounts'> | null
): LaunchAccountCandidate[] {
  const selected = getSelectedClaudeAccountIdForTarget(settings, {
    runtime: 'host',
    wslDistro: null
  })
  return accounts.map((account) => {
    const inactive = state?.inactiveClaudeAccounts?.find((entry) => entry.accountId === account.id)
    const active =
      state?.claude?.usageMetadata?.readingAccount?.accountId === account.id ? state.claude : null
    const usage = usageOf(inactive?.rateLimits ?? active)
    return {
      id: account.id,
      email: account.email,
      current: account.id === selected,
      ...(usage ? { usage } : {})
    }
  })
}
