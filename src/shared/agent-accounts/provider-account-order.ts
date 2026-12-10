export const ORDERED_ACCOUNT_PROVIDERS = ['claude', 'codex'] as const
export type OrderedAccountProvider = (typeof ORDERED_ACCOUNT_PROVIDERS)[number]
export type ProviderAccountOrder = Partial<Record<OrderedAccountProvider, string[]>>

/** Zod-free so the settings defaults can share it. */
export const PROVIDER_ACCOUNT_ORDERING_DEFAULTS = {
  providerAccountOrder: {},
  providerAccountTiers: {},
  reserveAllowed: {}
}

export function normalizeProviderAccountOrder<T extends { id: string }>(
  accounts: readonly T[],
  savedIds: unknown
): readonly T[] {
  if (!Array.isArray(savedIds) || savedIds.length === 0) {
    return accounts
  }
  const remaining = new Map(accounts.map((account) => [account.id, account]))
  const ordered: T[] = []
  for (const id of savedIds) {
    const account = remaining.get(id)
    if (account) {
      ordered.push(account)
      remaining.delete(id)
    }
  }
  return ordered.concat([...remaining.values()])
}

export function isCompleteProviderAccountOrder(
  accounts: readonly { id: string }[],
  ids: readonly string[]
): boolean {
  const requested = new Set(ids)
  return (
    requested.size === ids.length &&
    accounts.length === requested.size &&
    accounts.every((account) => requested.delete(account.id))
  )
}

/** Replace only the positions in the edited view, keeping the other runtime lanes in place. */
export function applyProviderAccountViewOrder(
  accounts: readonly { id: string }[],
  savedIds: readonly string[] | undefined,
  viewIds: readonly string[]
): string[] {
  const view = new Set(viewIds)
  let next = 0
  return normalizeProviderAccountOrder(accounts, savedIds).map(({ id }) =>
    view.has(id) ? viewIds[next++] : id
  )
}
