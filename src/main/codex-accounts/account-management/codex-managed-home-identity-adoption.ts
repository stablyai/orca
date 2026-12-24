import { bindCodexUser, codexLoginFields, savedCodexUser } from '../credentials/saved-codex-user'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import { codexAuthIdentityContradictsAccount } from '../credentials/codex-auth-identity'
import { matchesNamedCodexIdentity } from '../credentials/managed-codex-auth-readiness'

/** A `codex login` run inside a managed home swaps its account; label the row with what actually runs (#22284). */
export function adoptCodexManagedHomeIdentities(
  managedAccounts: readonly CodexManagedAccount[],
  readIdentity: (managedHomePath: string, expectedAccountId: string) => ResolvedCodexIdentity
): { accounts: CodexManagedAccount[]; learnedUserId: boolean; labelChanged: boolean } {
  let learnedUserId = false
  let labelChanged = false
  const accounts = managedAccounts.map((account) => {
    // WSL homes are read over UNC, which can block when the distro is stopped.
    if (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath)) {
      return account
    }
    let identity: ResolvedCodexIdentity
    try {
      identity = readIdentity(account.managedHomePath, account.id)
    } catch {
      return account
    }
    if (
      !savedCodexUser(account) &&
      account.signedOutAt === undefined &&
      identity.chatgptUserId &&
      matchesNamedCodexIdentity(identity, account)
    ) {
      const chatgptUser = bindCodexUser(account, identity.chatgptUserId)
      if (chatgptUser) {
        learnedUserId = true
        return { ...account, chatgptUser }
      }
    }
    if (!identity.email || !codexAuthIdentityContradictsAccount(identity, account)) {
      return account
    }
    console.warn('[codex-accounts] Managed home holds a different Codex login; updating its label')
    labelChanged = true
    return {
      ...account,
      ...codexLoginFields(identity, account.lastAuthenticatedAt),
      updatedAt: Date.now()
    }
  })
  return { accounts, learnedUserId, labelChanged }
}
