import { randomUUID } from 'node:crypto'
import type {
  AntigravityCredentialIdentity,
  AntigravityNativeCredential
} from './native-credential-codec'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'

type LookupIdentity = (accessToken: string) => Promise<AntigravityCredentialIdentity>

/** Saving agy's current login. `keepUnidentified`: saves one Google won't name, without an email.
 *  `replacing`: the saved account a sign-in replaced in agy's login; while it is selected, the
 *  saved login takes over the selection so launches don't restore the one signed in over. */
export type AntigravityLoginSaveOptions = { keepUnidentified?: boolean; replacing?: string }

/** agy can rewrite its login with a new refresh token and no id_token (e.g. after a long run), so
 *  no saved snapshot matches it; Google's userinfo names the account so the snapshot can follow. */
export class AntigravityRewrittenLoginIdentity {
  // One lookup per access token, so repeated reads of an unsaved login stay offline.
  private last: {
    accessToken: string
    identity: Promise<AntigravityCredentialIdentity | null>
  } | null = null

  constructor(
    private readonly lookup: () => LookupIdentity,
    private readonly now: () => number = Date.now
  ) {}

  async identifyForLaunch(
    current: AntigravityNativeCredential
  ): Promise<AntigravityCredentialIdentity | null> {
    if (current.identity) {
      return current.identity
    }
    if (this.last?.accessToken !== current.accessToken) {
      // Google rejects an expired access token, which agy refreshes on its next run; what Google
      // said about it while it worked still holds.
      if (current.accessTokenExpiresAt !== null && current.accessTokenExpiresAt <= this.now()) {
        return null
      }
      this.last = {
        accessToken: current.accessToken,
        identity: this.lookup()(current.accessToken).catch(() => null)
      }
    }
    return this.last.identity
  }

  async identify(
    current: AntigravityNativeCredential | null,
    accounts: readonly StoredAntigravityAccount[],
    matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
  ): Promise<AntigravityNativeCredential | null> {
    if (
      !current ||
      current.identity ||
      !accounts.some((account) => account.subject) ||
      accounts.some((account) => matches(account, current))
    ) {
      return current
    }
    const identity = await this.identifyForLaunch(current)
    return identity ? { ...current, identity } : current
  }

  /** Who a login being saved belongs to. `keepUnidentified` saves it without one when Google can't
   *  say, and doesn't ask at all once its access token expired, since Google rejects that token. */
  async identifyToSave(
    current: AntigravityNativeCredential,
    options?: AntigravityLoginSaveOptions
  ): Promise<AntigravityCredentialIdentity | null> {
    if (current.identity) {
      return current.identity
    }
    const keep = options?.keepUnidentified === true
    if (
      keep &&
      current.accessTokenExpiresAt !== null &&
      current.accessTokenExpiresAt <= this.now()
    ) {
      return null
    }
    return this.lookup()(current.accessToken).catch((error: unknown) => {
      if (keep) {
        return null
      }
      throw error
    })
  }
}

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
    readNative: () => Promise<AntigravityNativeCredential | null>
    now: () => number
    matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
    identifyToSave: (
      current: AntigravityNativeCredential,
      options?: AntigravityLoginSaveOptions
    ) => Promise<AntigravityCredentialIdentity | null>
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
  if (vault.accounts.some((entry) => deps.matches(entry, current))) {
    return deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      const existing = latest.accounts.find((entry) => deps.matches(entry, current))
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
  const identity = await deps.identifyToSave(current, options)
  if (!current.identity && (await deps.readNative())?.contents !== current.contents) {
    throw new Error('The native Antigravity account changed. Save the current account again.')
  }
  const identified = { ...current, identity }
  return deps.withVaultWrite(async () => {
    const latest = await deps.store.read()
    if (!latest.accounts.some((entry) => deps.matches(entry, identified))) {
      const timestamp = deps.now()
      latest.accounts.push({
        id: randomUUID(),
        email: identity?.email ?? current.emailHint ?? null,
        subject: identity?.subject ?? null,
        authMethod: current.authMethod,
        credentials: current.contents,
        createdAt: timestamp,
        updatedAt: timestamp
      })
    }
    deps.updateSnapshot(latest, identified)
    const kept = latest.accounts.find((entry) => deps.matches(entry, identified))
    await deps.logins.savedAs(latest, kept?.id, options?.replacing, identified)
    const applied = deps.logins.applyVerified(latest, identified)
    await deps.store.write(latest)
    applied.finish()
    return { vault: latest, current: identified, savedId: kept?.id ?? null }
  })
}
