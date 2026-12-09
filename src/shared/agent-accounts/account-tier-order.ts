import { accountsAfterInOrder } from './next-account-in-order'
import type {
  AccountTiers,
  ProviderAccountTiers,
  ReserveAllowed
} from '../settings/provider-account-tiers'
import type { OrderedAccountProvider } from './provider-account-order'

export function accountTierRank(config: AccountTiers, accountId: string): number {
  const assigned = Object.hasOwn(config.accountTier, accountId)
    ? config.accountTier[accountId]
    : undefined
  const index = config.tiers.findIndex((tier) => tier.id === assigned)
  return index !== -1 ? index : config.tiers.findIndex((tier) => !tier.reserve)
}

export function isAccountInReserve(config: AccountTiers | undefined, accountId: string): boolean {
  return config?.tiers[accountTierRank(config, accountId)]?.reserve === true
}

/** The account a switch leaves is no candidate. Signed out and regular, it may still have room, so
 *  it keeps the reserve closed as a signed-out candidate does. */
export function isSignedOutRegularAccount(
  config: AccountTiers | undefined,
  roster: readonly { id: string; signedOutAt?: number; lastAuthenticatedAt: number }[],
  accountId: string | null
): boolean {
  const account = config?.tiers.length ? roster.find(({ id }) => id === accountId) : undefined
  return (
    account?.signedOutAt !== undefined &&
    account.lastAuthenticatedAt <= account.signedOutAt &&
    !isAccountInReserve(config, account.id)
  )
}

export function accountSwitchCandidates<T extends { id: string }>(
  ordered: readonly T[],
  activeId: string | null,
  config: AccountTiers | undefined
): T[] {
  if (!config?.tiers.length) {
    return accountsAfterInOrder(ordered, activeId)
  }
  return ordered
    .filter(({ id }) => id !== activeId)
    .sort(
      (a, b) =>
        Number(isAccountInReserve(config, a.id)) - Number(isAccountInReserve(config, b.id)) ||
        accountTierRank(config, a.id) - accountTierRank(config, b.id)
    )
}

/** Changes whenever a provider's tiers or reserve switch change, so a skipped switch is retried. */
export function accountTierStateKey(
  settings: { providerAccountTiers?: ProviderAccountTiers; reserveAllowed?: ReserveAllowed },
  provider: OrderedAccountProvider
): string {
  const tiers = settings.providerAccountTiers?.[provider]
  return tiers ? `:${JSON.stringify(tiers)}:${settings.reserveAllowed?.[provider] === true}` : ''
}
