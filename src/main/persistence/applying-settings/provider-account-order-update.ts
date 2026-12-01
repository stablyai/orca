import {
  isCompleteProviderAccountOrder,
  normalizeProviderAccountOrder,
  ORDERED_ACCOUNT_PROVIDERS
} from '../../../shared/agent-accounts/provider-account-order'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ProviderAccountOrderSchema } from '../../../shared/settings/provider-account-order-schema'

const ROSTER_KEYS = {
  claude: 'claudeManagedAccounts',
  codex: 'codexManagedAccounts'
} as const

export function applyProviderAccountOrderUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): void {
  if (
    updates.providerAccountOrder === undefined &&
    updates.claudeManagedAccounts === undefined &&
    updates.codexManagedAccounts === undefined
  ) {
    return
  }
  const requested = ProviderAccountOrderSchema.parse(updates.providerAccountOrder ?? {})
  const stored = current.providerAccountOrder
  const order = { ...stored }
  let changed = false
  for (const provider of ORDERED_ACCOUNT_PROVIDERS) {
    const rosterKey = ROSTER_KEYS[provider]
    const accounts = current[rosterKey]
    const ids = requested[provider]
    if (ids) {
      if (!isCompleteProviderAccountOrder(accounts, ids)) {
        throw new Error('Accounts changed. Refresh the account list and try again.')
      }
      order[provider] = ids
      changed = true
    }
    const nextAccounts = updates[rosterKey]
    if (nextAccounts) {
      // Registration may move a reauthenticated ID within the roster. Keep its previous rank.
      const previous = normalizeProviderAccountOrder(accounts, order[provider]).map(({ id }) => id)
      const next = normalizeProviderAccountOrder(nextAccounts, previous).map(({ id }) => id)
      if (
        next.length !== order[provider]?.length ||
        next.some((id, i) => id !== order[provider]?.[i])
      ) {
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
