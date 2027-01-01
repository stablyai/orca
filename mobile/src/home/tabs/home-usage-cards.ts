import {
  getAccountUsageReadings,
  getActiveProviderRateLimits,
  getInactiveProviderUsage,
  getOtherUsageProviders,
  getSystemDefaultProviderUsage,
  hasActiveProviderUsage,
  hasRenderableUsage,
  type ProviderKey
} from '../../accounts/usage/usage-selectors'
import { accountPlace, accountPlaceNames, systemDefaultPlace } from '../../accounts/account-place'
import type { AccountsSnapshot, ProviderRateLimits } from '../../accounts/accounts-snapshot'
import { getActiveCodexAccountIdForRateLimitTarget } from '../../accounts/usage/codex-reset-credit'
import { getCodexAccountDisplayDetail } from '#shared/agent-accounts/codex-account-display-label'
import {
  getUsageWindowSections,
  hasWindowsOrPrepaidBalance
} from '#shared/agent-usage/display/usage-provider-windows'

export type HomeUsageCard = {
  /** Usage provider id rendered by this card (e.g. 'claude', 'codex', 'grok', 'cursor'). */
  provider: string
  /** Unique key within its section. */
  key: string
  /** The managed account's id, or null for System default / single-login providers. */
  accountId: string | null
  email: string | null
  displayName?: string
  /** Claude's organization, or Codex's workspace plus an id prefix when accounts share an email; then the account's place. */
  subtitle: string | null
  /** Multi-account managed providers show account titles, Active badges, and empty placeholder bars. */
  managedProvider: boolean
  active: boolean
  limits: ProviderRateLimits | null
  fetching: boolean
  /** Per-card updated timestamp used by non-managed providers whose polls run independently. */
  updatedAt: number | null
  /** System default shows meters only once its login has reported quota; error-only providers show only their note. */
  metered: boolean
}

export type HomeUsageSection = {
  id: ProviderKey | 'other'
  /** When the active login's usage was last fetched (managed providers); null for 'other' where cards track their own. */
  updatedAt: number | null
  cards: HomeUsageCard[]
}

export function hasPercentageUsageMeter(sections: readonly HomeUsageSection[]): boolean {
  return sections.some((section) =>
    section.cards.some(
      (card) =>
        card.metered &&
        card.limits != null &&
        getUsageWindowSections(card.limits).some((section) => section.window !== null)
    )
  )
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
  const placeName = accountPlaceNames(snapshot[provider].accounts)
  const defaultPlace = systemDefaultPlace(snapshot, provider)
  const cards: HomeUsageCard[] = []
  const systemDefault = getSystemDefaultProviderUsage(snapshot, provider, activeId, readingFor)
  if (activeId === null || hasActiveProviderUsage(systemDefault.limits)) {
    cards.push({
      provider,
      key: 'default',
      accountId: null,
      email: null,
      subtitle: defaultPlace && placeName(defaultPlace),
      managedProvider: true,
      active: activeId === null,
      limits: systemDefault.limits,
      fetching: systemDefault.isFetching,
      updatedAt: null,
      metered: hasActiveProviderUsage(systemDefault.limits)
    })
  }
  for (const account of managedAccounts(snapshot, provider)) {
    const active = account.id === activeId
    const inactive = active ? null : getInactiveProviderUsage(snapshot, provider, account.id)
    const limits = readingFor(account)
    cards.push({
      provider,
      key: account.id,
      accountId: account.id,
      email: account.email,
      displayName: account.displayName,
      subtitle:
        [account.subtitle, placeName(accountPlace(account))].filter(Boolean).join(' · ') || null,
      managedProvider: true,
      active,
      limits,
      fetching: active ? activeFetching : inactive?.isFetching === true,
      updatedAt: null,
      metered: true
    })
  }
  return cards.sort((left, right) => Number(right.active) - Number(left.active))
}

/** Every provider with usage to show on one desktop: Claude, Codex, and every other reported provider. */
export function selectHomeUsageSections(snapshot: AccountsSnapshot): HomeUsageSection[] {
  const sections: HomeUsageSection[] = PROVIDERS.filter((provider) =>
    hasRenderableUsage(snapshot, provider)
  ).map((provider) => {
    const updatedAt = getActiveProviderRateLimits(snapshot, provider)?.updatedAt ?? 0
    return {
      id: provider,
      updatedAt: updatedAt > 0 ? updatedAt : null,
      cards: selectHomeUsageCards(snapshot, provider)
    }
  })

  const otherProviders = getOtherUsageProviders(snapshot)
  if (otherProviders.length > 0) {
    sections.push({
      id: 'other',
      updatedAt: null,
      cards: otherProviders.map((limits) => {
        const metered = hasWindowsOrPrepaidBalance(limits)
        return {
          provider: limits.provider,
          key: limits.provider,
          accountId: null,
          email: null,
          subtitle: null,
          managedProvider: false,
          active: false,
          limits,
          fetching: limits.status === 'fetching',
          updatedAt: metered && limits.updatedAt > 0 ? limits.updatedAt : null,
          metered
        }
      })
    })
  }

  return sections
}
