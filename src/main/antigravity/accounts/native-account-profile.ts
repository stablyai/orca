import type {
  AntigravityAccountSwitchedCallback,
  AntigravityCredentialBackend as NativeBackend
} from '../credentials/native-account-selection-commit'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { resolveAntigravityLogin } from './native-account-match'
import { removeAntigravityVaultAccount } from './native-account-state'

export type ProfileBackend = NativeBackend & { readForImport?: NativeBackend['read'] }

export function privateAccountLogin(vault: AntigravityAccountVault) {
  const row = vault.accounts.find((account) => account.id === vault.selectedAccountId)
  if (!row || (row.signedOutAt ?? -1) >= row.updatedAt) {
    return null
  }
  const { id: accountId, email, subject, authMethod } = row
  return { accountId, email, subject, authMethod }
}

export async function selectPrivateAccount(
  store: AntigravityAccountStore,
  id: string | null,
  switched?: AntigravityAccountSwitchedCallback
) {
  const vault = await store.read()
  if (id !== null && !vault.accounts.some((account) => account.id === id)) {
    throw new Error('Antigravity account was not found.')
  }
  const previous = vault.selectedAccountId
  if (previous !== id || vault.pendingAutomaticSelection || vault.pendingManualSelection) {
    vault.selectedAccountId = id
    delete vault.pendingAutomaticSelection
    delete vault.pendingManualSelection
    delete vault.driftingAccountIds
    await store.write(vault)
    if (previous !== id) {
      switched?.(previous)
    }
  }
  return vault
}

export async function prepareAccountProfile(
  userData: string,
  id: string,
  { store, backend }: { store: AntigravityAccountStore; backend: ProfileBackend },
  now: () => number
) {
  const { syncProfileCredential } = await import('../profiles/antigravity-profile-credential')
  const { ensureAntigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const vault = await store.read()
  const row = vault.accounts.find((account) => account.id === id)
  if (!row) {
    throw new Error('Antigravity account was not found.')
  }
  const { profileDir } = await ensureAntigravityProfileDir(userData, id)
  return withAntigravityProfileLock(profileDir, async () => {
    const next = await syncProfileCredential(profileDir, row, async () => {
      if (!backend.readForImport) {
        throw new Error('The computer’s Antigravity login could not be read.')
      }
      const current = await backend.readForImport()
      const owner = current && resolveAntigravityLogin(vault.accounts, current)
      return owner?.status === 'match' && owner.account === row ? current : null
    })
    // Usage stamps whole milliseconds. Bind a folder mismatch to this revision only.
    const mismatchAt = row.updatedAt + 0.5
    if (next === 'mismatch') {
      if ((row.signedOutAt ?? -1) < row.updatedAt) {
        row.signedOutAt = mismatchAt
        await store.write(vault)
      }
      throw new Error('Sign in again with the original Antigravity account.')
    }
    const changed = next && next.contents !== row.credentials
    if (changed) {
      row.credentials = next.contents
      row.updatedAt = now()
    }
    if (changed || row.signedOutAt === mismatchAt) {
      delete row.signedOutAt
      await store.write(vault)
    }
    return profileDir
  })
}

export async function removePrivateAccount(
  userData: string,
  id: string,
  store: AntigravityAccountStore
) {
  const { antigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const { removeProfileCredentials } = await import('../profiles/antigravity-profile-credential')
  return withAntigravityProfileLock(antigravityProfileDir(userData, id), () =>
    removeAntigravityVaultAccount(store, id, undefined, () =>
      removeProfileCredentials(userData, id)
    )
  )
}
