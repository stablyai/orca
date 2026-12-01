import {
  getAccountUsageReadings,
  getActiveProviderRateLimits,
  getInactiveProviderUsage,
  getSystemDefaultProviderUsage,
  hasActiveProviderUsage,
  hasRenderableUsage,
  type ProviderKey
} from '../../accounts/usage/usage-selectors'
import {
  ProviderRateLimitsSchema,
  type AccountsSnapshot,
  type ProviderRateLimits
} from '../../accounts/accounts-snapshot'
import { getActiveCodexAccountIdForRateLimitTarget } from '../../accounts/usage/codex-reset-credit'
import { getCodexAccountDisplayDetail } from '../../../../src/shared/agent-accounts/codex-account-display-label'

export type HomeUsageCard = {
  /** The managed account's id, or null for the agent's own login (System default). */
  accountId: string | null
  email: string | null
  displayName?: string
  /** Claude's organization, or Codex's workspace plus an id prefix when accounts share an email. */
  subtitle: string | null
  active: boolean
  limits: ProviderRateLimits | null
  fetching: boolean
  /** System default shows meters only once its login has reported quota. */
  metered: boolean
}

export type HomeUsageProviderKey = ProviderKey | 'grok'

export type HomeUsageSection = {
  provider: HomeUsageProviderKey
  /** When the active login's usage was last fetched; null before the first fetch. */
  updatedAt: number | null
  cards: HomeUsageCard[]
}

const PROVIDERS: readonly ProviderKey[] = ['claude', 'codex']

// Codex picks its active account per runtime target, so read it the way the Accounts screen does.
function activeAccountId(snapshot: AccountsSnapshot, provider: ProviderKey): string | null {
  if (provider === 'codex' && snapshot.codex.activeAccountIdsByRuntime) {
    return getActiveCodexAccountIdForRateLimitTarget(snapshot)
  }
  return snapshot[provider].activeAccountId
}

function managedAccounts(snapshot: AccountsSnapshot, provider: ProviderKey) {
  return provider === 'claude'
    ? snapshot.claude.accounts.map((account) => ({
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        subtitle: account.organizationName ?? null,
        managedAuthRuntime: account.managedAuthRuntime,
        wslDistro: account.wslDistro
      }))
    : snapshot.codex.accounts.map((account) => ({
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        subtitle: getCodexAccountDisplayDetail(account, snapshot.codex.accounts),
        managedHomeRuntime: account.managedHomeRuntime,
        wslDistro: account.wslDistro
      }))
}

/** One card per login on the provider, active first; an unselected System default shows once the host has its reading. */
export function selectHomeUsageCards(
  snapshot: AccountsSnapshot,
  provider: ProviderKey
): HomeUsageCard[] {
  const activeId = activeAccountId(snapshot, provider)
  const activeFetching = getActiveProviderRateLimits(snapshot, provider)?.status === 'fetching'
  const readingFor = getAccountUsageReadings(snapshot, provider)
  const cards: HomeUsageCard[] = []
  const systemDefault = getSystemDefaultProviderUsage(snapshot, provider, activeId, readingFor)
  if (activeId === null || hasActiveProviderUsage(systemDefault.limits)) {
    cards.push({
      accountId: null,
      email: null,
      subtitle: null,
      active: activeId === null,
      limits: systemDefault.limits,
      fetching: systemDefault.isFetching,
      metered: hasActiveProviderUsage(systemDefault.limits)
    })
  }
  for (const account of managedAccounts(snapshot, provider)) {
    const active = account.id === activeId
    const inactive = active ? null : getInactiveProviderUsage(snapshot, provider, account.id)
    const limits = readingFor(account)
    cards.push({
      accountId: account.id,
      email: account.email,
      displayName: account.displayName,
      subtitle: account.subtitle,
      active,
      limits,
      fetching: active ? activeFetching : inactive?.isFetching === true,
      metered: true
    })
  }
  return cards.sort((left, right) => Number(right.active) - Number(left.active))
}

/** The providers with usage to show on one host. */
export function selectHomeUsageSections(snapshot: AccountsSnapshot): HomeUsageSection[] {
  const sections: HomeUsageSection[] = PROVIDERS.filter((provider) =>
    hasRenderableUsage(snapshot, provider)
  ).map((provider) => {
    const updatedAt = getActiveProviderRateLimits(snapshot, provider)?.updatedAt ?? 0
    return {
      provider,
      updatedAt: updatedAt > 0 ? updatedAt : null,
      cards: selectHomeUsageCards(snapshot, provider)
    }
  })
  const parsed = ProviderRateLimitsSchema.safeParse(snapshot.rateLimits.grok)
  const limits = parsed.success && parsed.data.provider === 'grok' ? parsed.data : null
  const hasWindow = Boolean(limits?.weekly || limits?.monthly)
  if (
    snapshot.rateLimits.grokAuthConfigured === true ||
    hasWindow ||
    limits?.status === 'error' ||
    limits?.status === 'fetching'
  ) {
    const fetching = limits == null || limits.status === 'idle' || limits.status === 'fetching'
    sections.push({
      provider: 'grok',
      updatedAt: hasWindow && limits && limits.updatedAt > 0 ? limits.updatedAt : null,
      cards: [
        {
          accountId: null,
          email: null,
          subtitle: null,
          active: true,
          limits,
          fetching,
          metered: hasWindow || fetching
        }
      ]
    })
  }
  return sections
}
