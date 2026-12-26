import { normalizeManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import type { AntigravityAccountStore } from './native-account-store'

/** Sets or clears a saved account's custom display name in the vault without touching native credentials. */
export async function renameAntigravityVaultAccount(
  store: AntigravityAccountStore,
  accountId: string,
  displayName: string | null
): Promise<{ accountId: string; displayName: string | null }> {
  const normalized = normalizeManagedAccountDisplayName(displayName)
  const vault = await store.read()
  const account = vault.accounts.find((entry) => entry.id === accountId)
  if (!account) {
    throw new Error('Antigravity account was not found.')
  }
  if ((account.displayName ?? null) !== normalized) {
    if (normalized === null) {
      delete account.displayName
    } else {
      account.displayName = normalized
    }
    await store.write(vault)
  }
  return { accountId: account.id, displayName: account.displayName ?? null }
}

/** Per-service mutex for fast read-modify-write vault metadata updates (never held across keychain prompts). */
export function createVaultMutationLock(): <T>(operation: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation, operation)
    queue = next.catch(() => undefined)
    return next
  }
}
