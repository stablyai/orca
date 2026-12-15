import type { CodexAccountSelectionDependencies } from './codex-account-selection'
import type { CodexAuthIdentity as ResolvedCodexIdentity } from '../credentials/codex-auth-identity'
import { codexAuthIdentityContradictsAccount } from '../credentials/codex-auth-identity'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

export function adoptCodexManagedHomeIdentities(
  dependencies: Pick<CodexAccountSelectionDependencies, 'store' | 'readIdentityFromHostHome'>
): void {
  const settings = dependencies.store.getSettings()
  let changed = false
  const accounts = settings.codexManagedAccounts.map((account) => {
    // WSL homes are read over UNC, which can block when the distro is stopped.
    if (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath)) {
      return account
    }
    let identity: ResolvedCodexIdentity
    try {
      identity = dependencies.readIdentityFromHostHome(account.managedHomePath, account.id)
    } catch {
      return account
    }
    if (!identity.email || !codexAuthIdentityContradictsAccount(identity, account)) {
      return account
    }
    console.warn('[codex-accounts] Managed home holds a different Codex login; updating its label')
    changed = true
    return {
      ...account,
      email: identity.email,
      providerAccountId: identity.providerAccountId,
      workspaceLabel: identity.workspaceLabel,
      workspaceAccountId: identity.workspaceAccountId,
      updatedAt: Date.now()
    }
  })
  if (changed) {
    dependencies.store.updateSettings({ codexManagedAccounts: accounts })
  }
}
