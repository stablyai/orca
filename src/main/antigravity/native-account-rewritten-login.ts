import { randomUUID } from 'node:crypto'
import { readAgyCredentialEmail, type AntigravityNativeCredential } from './native-credential-codec'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'

/** Saving agy's current login. `keepUnidentified`: saves one without an id_token or stored email.
 *  `replacing`: the saved account a sign-in replaced in agy's login; while it is selected, the
 *  saved login takes over the selection so launches don't restore the one signed in over. */
export type AntigravityLoginSaveOptions = { keepUnidentified?: boolean; replacing?: string }

/** Moves the selection from the account a sign-in replaced to the login it saved. */
export function takeOverReplacedSelection(
  vault: AntigravityAccountVault,
  savedId: string | undefined,
  replacing: string | undefined
): boolean {
  if (!savedId || !replacing || vault.selectedAccountId !== replacing || savedId === replacing) {
    return false
  }
  vault.selectedAccountId = savedId
  return true
}

export async function saveAntigravityLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  options: AntigravityLoginSaveOptions | undefined,
  deps: {
    store: AntigravityAccountStore
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
    now: () => number
    matches: (
      account: StoredAntigravityAccount,
      current: AntigravityNativeCredential,
      accounts?: readonly StoredAntigravityAccount[]
    ) => boolean
    updateSnapshot: (vault: AntigravityAccountVault, current: AntigravityNativeCredential) => void
    logins: {
      savedAs: (
        vault: AntigravityAccountVault,
        accountId: string | undefined,
        replacing: string | undefined,
        identified?: AntigravityNativeCredential
      ) => Promise<boolean>
      applyVerified: (
        vault: AntigravityAccountVault,
        current?: AntigravityNativeCredential
      ) => { changed: boolean; finish: () => void }
    }
  }
): Promise<{
  vault: AntigravityAccountVault
  current: AntigravityNativeCredential
  savedId: string | null
}> {
  if (vault.accounts.some((entry) => deps.matches(entry, current, vault.accounts))) {
    return deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      const existing = latest.accounts.find((entry) =>
        deps.matches(entry, current, latest.accounts)
      )
      if (existing) {
        const savedChanged = await deps.logins.savedAs(
          latest,
          existing.id,
          options?.replacing,
          current
        )
        const applied = deps.logins.applyVerified(latest, current)
        if (savedChanged || applied.changed) {
          await deps.store.write(latest)
        }
        applied.finish()
        return { vault: latest, current, savedId: existing.id }
      }
      return { vault: latest, current, savedId: null }
    })
  }
  const email = current.identity ? current.identity.email : readAgyCredentialEmail(current.contents)
  const subject = current.identity?.subject ?? null
  if (!current.identity && !email && options?.keepUnidentified !== true) {
    throw new Error(
      "Orca can't tell which Google account agy is signed in to. Run agy once, then save again."
    )
  }
  return deps.withVaultWrite(async () => {
    const latest = await deps.store.read()
    if (!latest.accounts.some((entry) => deps.matches(entry, current, latest.accounts))) {
      const timestamp = deps.now()
      latest.accounts.push({
        id: randomUUID(),
        email,
        subject,
        authMethod: current.authMethod,
        credentials: current.contents,
        createdAt: timestamp,
        updatedAt: timestamp
      })
    }
    deps.updateSnapshot(latest, current)
    const kept = latest.accounts.find((entry) => deps.matches(entry, current, latest.accounts))
    await deps.logins.savedAs(latest, kept?.id, options?.replacing, current)
    const applied = deps.logins.applyVerified(latest, current)
    await deps.store.write(latest)
    applied.finish()
    return { vault: latest, current, savedId: kept?.id ?? null }
  })
}
