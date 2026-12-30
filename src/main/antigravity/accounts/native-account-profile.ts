import {
  AntigravityKeychainAccessError,
  withBriefKeychainAccess
} from '../credentials/native-macos-credentials'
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
  if (!row || row.profileOwnerMismatch || (row.signedOutAt ?? -1) >= row.updatedAt) {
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

class ProfileImportRequired extends Error {}

export async function prepareAccountProfile(
  userData: string,
  id: string,
  { store, backend }: { store: AntigravityAccountStore; backend: ProfileBackend },
  now: () => number,
  purpose: 'chat' | 'terminal' | undefined,
  locked: <T>(operation: () => Promise<T>) => Promise<T>
) {
  const read = async () => {
    if (!backend.readForImport) {
      throw new Error('The computer’s Antigravity login could not be read.')
    }
    return backend.readForImport()
  }
  const sync = (firstUse?: NativeBackend['read']) =>
    locked(() => syncAccountProfile(userData, id, store, now, purpose === 'terminal', firstUse))
  if (purpose === undefined) {
    return sync(read)
  }
  try {
    return await sync()
  } catch (error) {
    if (!(error instanceof ProfileImportRequired)) {
      throw error
    }
  }
  // A keychain dialog must hold neither queue. Recheck the row and folder when it answers.
  const current = await withBriefKeychainAccess(read).catch((error: unknown) => {
    if (error instanceof AntigravityKeychainAccessError && error.locked) {
      throw new Error('The macOS keychain is locked. Unlock it and try again.')
    }
    throw error
  })
  return sync(async () => current)
}

async function syncAccountProfile(
  userData: string,
  id: string,
  store: AntigravityAccountStore,
  now: () => number,
  terminal: boolean,
  read?: NativeBackend['read']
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
      if (!read) {
        throw new ProfileImportRequired()
      }
      const current = await read()
      const owner = current && resolveAntigravityLogin(vault.accounts, current)
      return owner?.status === 'match' && owner.account === row ? current : null
    })
    if (next === 'mismatch') {
      if (!row.profileOwnerMismatch) {
        row.profileOwnerMismatch = true
        await store.write(vault)
      }
      throw new Error('Sign in again with the original Antigravity account.')
    }
    const changed = next && next.contents !== row.credentials
    if (changed) {
      row.credentials = next.contents
      row.updatedAt = now()
      delete row.signedOutAt
    }
    if (changed || row.profileOwnerMismatch) {
      delete row.profileOwnerMismatch
      await store.write(vault)
    }
    if (terminal) {
      const { linkTerminalFiles } = await import('../profiles/agy-terminal-profile')
      await linkTerminalFiles(profileDir)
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
  const { removeAccountChatLogins } = await import('../sessions/removed-account-chat-logins')
  let accounts: AntigravityAccountVault['accounts'] = []
  const vault = await withAntigravityProfileLock(antigravityProfileDir(userData, id), () =>
    removeAntigravityVaultAccount(store, id, undefined, (before) => {
      accounts = before
      return removeProfileCredentials(userData, id)
    })
  )
  return { vault, removeCopies: () => removeAccountChatLogins(userData, id, accounts) }
}
