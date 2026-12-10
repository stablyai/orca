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

/** `config` with each of `accountIds` saved in the tier that shows it, so an edit to the tiers
 *  moves no account that sat in one by default. An account no tier shows stays unassigned. */
export function withShownAccountTiers(
  config: AccountTiers,
  accountIds: readonly string[]
): AccountTiers {
  const shown = accountIds.flatMap((id): [string, string][] => {
    const tier = config.tiers[accountTierRank(config, id)]
    return tier ? [[id, tier.id]] : []
  })
  return {
    ...config,
    accountTier: Object.fromEntries([...Object.entries(config.accountTier), ...shown])
  }
}

/** The order after `accountId` drops on `targetId`, counted in the order the tiers show the
 *  accounts (unassigned first, then tier by tier), which the saved order need not match. */
export function accountOrderAfterTierDrop(
  config: AccountTiers,
  orderedIds: readonly string[],
  accountId: string,
  targetId: string
): string[] | undefined {
  const rank = (id: string) => accountTierRank(config, id)
  const shown = [...orderedIds].sort((a, b) => rank(a) - rank(b))
  const from = shown.indexOf(accountId)
  const to = shown.indexOf(targetId)
  if (from === -1 || to === -1 || from === to) {
    return undefined
  }
  shown.splice(to, 0, ...shown.splice(from, 1))
  return shown
}

export function isAccountInReserve(config: AccountTiers | undefined, accountId: string): boolean {
  return config?.tiers[accountTierRank(config, accountId)]?.reserve === true
}

/** The account a switch leaves is no candidate. True: it is regular, not paused and signed out, so
 *  it may still have room and keeps the reserve closed as a signed-out candidate does. Undefined:
 *  the candidates decide. */
export function leftAccountMayHaveRoom(
  config: AccountTiers | undefined,
  roster: readonly { id: string; signedOutAt?: number; lastAuthenticatedAt: number }[],
  accountId: string | null,
  paused: ReadonlySet<string>
): boolean | undefined {
  const account =
    config?.tiers.length && !paused.has(accountId ?? '')
      ? roster.find(({ id }) => id === accountId)
      : undefined
  const signedOut =
    account?.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt
  return (signedOut && !isAccountInReserve(config, account.id)) || undefined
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
