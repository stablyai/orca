import {
  isCompleteProviderAccountOrder,
  normalizeProviderAccountOrder,
  ORDERED_ACCOUNT_PROVIDERS
} from '../../../shared/agent-accounts/provider-account-order'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ProviderAccountOrderUpdateSchema } from '../../../shared/settings/provider-account-order-schema'

const ROSTER_KEYS = {
  claude: 'claudeManagedAccounts',
  codex: 'codexManagedAccounts'
} as const

function matchesOrder(current: readonly string[] | undefined, next: readonly string[]): boolean {
  return current?.length === next.length && next.every((id, index) => id === current[index])
}

export function applyProviderAccountOrderUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): void {
  if ('experimentalAccountSwitching' in updates) {
    updates.experimentalAccountSwitching = updates.experimentalAccountSwitching === true
  }
  if (
    current.experimentalAccountSwitching !== true ||
    updates.experimentalAccountSwitching === false
  ) {
    if (updates.providerAccountOrder !== undefined) {
      throw new Error('Account switching experiment is disabled')
    }
    delete updates.providerAccountOrder
    return
  }
  if (
    !('providerAccountOrder' in updates) &&
    updates.claudeManagedAccounts === undefined &&
    updates.codexManagedAccounts === undefined
  ) {
    return
  }
  const requested = ProviderAccountOrderUpdateSchema.parse(updates.providerAccountOrder ?? {})
  const stored = current.providerAccountOrder
  const order = { ...stored }
  let changed = false
  for (const provider of ORDERED_ACCOUNT_PROVIDERS) {
    const rosterKey = ROSTER_KEYS[provider]
    const accounts: readonly { id: string; updatedAt: number }[] = current[rosterKey]
    const ids = requested[provider]
    if (ids) {
      if (!isCompleteProviderAccountOrder(accounts, ids)) {
        throw new Error('Accounts changed. Refresh the account list and try again.')
      }
      if (!matchesOrder(order[provider], ids)) {
        order[provider] = ids
        changed = true
      }
    }
    const nextAccounts = updates[rosterKey]
    if (nextAccounts) {
      // Preserve the visible newest-first order on existing profiles until the user makes a move.
      const previous = order[provider]
        ? normalizeProviderAccountOrder(accounts, order[provider])
        : accounts.toSorted((a, b) => b.updatedAt - a.updatedAt)
      const next = normalizeProviderAccountOrder<{ id: string }>(
        nextAccounts,
        previous.map(({ id }) => id)
      ).map(({ id }) => id)
      if (!matchesOrder(order[provider], next)) {
        order[provider] = next
        changed = true
      }
    }
  }
  if (changed) {
    updates.providerAccountOrder = order
  } else {
    delete updates.providerAccountOrder
  }
}
