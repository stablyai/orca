import {
  parseAntigravityNativeCredential as parse,
  resolveAntigravityLoginEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import type {
  AntigravityAccountSwitchedCallback,
  AntigravityCredentialBackend
} from '../credentials/native-account-selection-commit'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'

function importOwner(accounts: StoredAntigravityAccount[], login: AntigravityNativeCredential) {
  const sameMethod = accounts.filter((row) => row.authMethod === login.authMethod)
  const grant =
    login.refreshToken &&
    sameMethod.filter((row) => parse(row.credentials).refreshToken === login.refreshToken)
  const subject = login.identity?.subject
  if (grant && grant.length === 1) {
    const row = grant[0]
    return subject && row.subject && row.subject !== subject ? undefined : row
  }
  const email = resolveAntigravityLoginEmail(login)?.toLowerCase()
  const matches = sameMethod.filter((row) =>
    row.subject && subject
      ? row.subject === subject
      : email && resolveStoredAntigravityEmail(row)?.toLowerCase() === email
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function privateAccountLogin(vault: AntigravityAccountVault) {
  const row = vault.accounts.find((account) => account.id === vault.selectedAccountId)
  if (!row) {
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
  {
    store,
    backend,
    withVaultWrite
  }: {
    store: AntigravityAccountStore
    backend: AntigravityCredentialBackend
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
  },
  now: () => number
) {
  const { syncProfileCredential } = await import('../profiles/antigravity-profile-credential')
  const { ensureAntigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const { accounts } = await store.read()
  const row = accounts.find((account) => account.id === id)
  if (!row) {
    throw new Error('Antigravity account was not found.')
  }
  const { profileDir } = await ensureAntigravityProfileDir(userData, id)
  return withAntigravityProfileLock(profileDir, async () => {
    const next = await syncProfileCredential(profileDir, parse(row.credentials), async () => {
      const current = await backend.readForImport?.().catch(() => null)
      return current && importOwner(accounts, current) === row ? current : null
    })
    if (next && next.contents !== row.credentials) {
      await withVaultWrite(async () => {
        const latest = await store.read()
        const target = latest.accounts.find((account) => account.id === id)
        if (
          !target ||
          target.credentials !== row.credentials ||
          target.authMethod !== next.authMethod ||
          (target.subject && next.identity && target.subject !== next.identity.subject)
        ) {
          throw new Error('Antigravity account changed.')
        }
        target.credentials = next.contents
        target.updatedAt = now()
        delete target.signedOutAt
        await store.write(latest)
      })
    }
    return profileDir
  })
}
