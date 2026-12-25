import {
  isCompleteProviderAccountOrder,
  normalizeProviderAccountOrder
} from '../../../shared/agent-accounts/provider-account-order'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'

export function orderedAntigravityVault(
  vault: AntigravityAccountVault,
  enabled: boolean
): AntigravityAccountVault {
  return enabled && vault.accountOrder
    ? { ...vault, accounts: [...normalizeProviderAccountOrder(vault.accounts, vault.accountOrder)] }
    : vault
}

export async function reorderAntigravityVault(
  store: AntigravityAccountStore,
  ids: readonly string[],
  enabled: () => boolean
): Promise<void> {
  const assertEnabled = () => {
    if (!enabled()) {
      throw new Error('Account switching experiment is disabled')
    }
  }
  assertEnabled()
  const vault = await store.read()
  assertEnabled()
  if (!isCompleteProviderAccountOrder(vault.accounts, ids)) {
    throw new Error('Saved Antigravity accounts changed. Refresh before reordering again.')
  }
  if (orderedAntigravityVault(vault, true).accounts.some(({ id }, index) => id !== ids[index])) {
    await store.write({ ...vault, accountOrder: [...ids] })
  }
}
