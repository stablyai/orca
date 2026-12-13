import type { ClaudeManagedAccountSummary } from '../../../shared/agent-accounts/managed-account-types'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'

const VERIFIED_FOR_MS = 60_000

/** Read-only: does this account folder hold a login Claude can still use (no refresh is attempted)? */
async function folderHoldsUsableLogin(home: string): Promise<boolean> {
  if ((await resolveLoginShellEnvironment()).CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined) {
    return true
  }
  const login = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: home,
    keychainConfigDir: home,
    // Keeps an unreadable store's evidence, so an uncertain login is not called unusable.
    forRenewalCheck: true
  })
  // An unreadable store is no answer, so it never claims the login is gone.
  if (login.unavailable || login.hasRefreshableCredentials) {
    return true
  }
  return Boolean(login.token) && (login.accessTokenExpiresAt ?? Infinity) > Date.now()
}

/** A saved account whose folder reads "signed out" may still work: the sign-in prompt only shows once
 *  its stored login is proven unusable. Verified answers are remembered briefly. */
export class ClaudeLoginVerifier {
  private readonly usableAt = new Map<string, number>()
  private running = false

  apply(account: ClaudeManagedAccountSummary): ClaudeManagedAccountSummary {
    const at = this.usableAt.get(account.id)
    if (!account.needsSignIn || at === undefined || Date.now() - at > VERIFIED_FOR_MS) {
      return account
    }
    const { needsSignIn: _needsSignIn, ...usable } = account
    return usable
  }

  async verify(accounts: readonly ClaudeManagedAccountSummary[]): Promise<void> {
    await Promise.all(
      accounts
        .filter((account) => account.needsSignIn && account.home)
        .map(async (account) => {
          try {
            if (await folderHoldsUsableLogin(account.home!)) {
              this.usableAt.set(account.id, Date.now())
            } else {
              this.usableAt.delete(account.id)
            }
          } catch {
            this.usableAt.delete(account.id)
          }
        })
    )
  }

  /** Checks in the background so a synchronous list is right the next time it is read. */
  kick(accounts: readonly ClaudeManagedAccountSummary[]): void {
    if (this.running || !accounts.some((account) => account.needsSignIn && account.home)) {
      return
    }
    this.running = true
    void this.verify(accounts).finally(() => {
      this.running = false
    })
  }

  async mustSignIn(account: ClaudeManagedAccountSummary): Promise<boolean> {
    if (!account.needsSignIn) {
      return false
    }
    await this.verify([account])
    return this.apply(account).needsSignIn === true
  }
}
