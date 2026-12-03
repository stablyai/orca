import type {
  AntigravityCredentialIdentity,
  AntigravityNativeCredential
} from './native-credential-codec'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'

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
    if (this.last?.accessToken !== current.accessToken) {
      // Google rejects an expired access token, which agy refreshes on its next run; what Google
      // said about it while it worked still holds.
      if (current.accessTokenExpiresAt !== null && current.accessTokenExpiresAt <= this.now()) {
        return current
      }
      this.last = {
        accessToken: current.accessToken,
        identity: this.lookup()(current.accessToken).catch(() => null)
      }
    }
    const identity = await this.last.identity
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
