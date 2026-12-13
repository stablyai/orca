import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import { claudeAccountDistroKey } from '../../../shared/claude-account-identity'
import { isSameClaudeLogin, type ClaudeFolderLogin } from '../sign-in/claude-account-folder'

/** An account folder's login, recording what Claude changed about it (an organization's name, say).
 *  A folder signed in as someone else shows its real login, with the old email noted on the account,
 *  so a label never claims a login the folder does not hold. Two accounts on one login are flagged by
 *  the list, never removed here. */
export function observedClaudeFolderLogin(
  account: ClaudeManagedAccount,
  login: ClaudeFolderLogin | null,
  store: {
    accounts: () => ClaudeManagedAccount[]
    save: (accounts: ClaudeManagedAccount[]) => void
    saved: () => ClaudeManagedAccount | undefined
    evict: () => void
  }
): { login: ClaudeFolderLogin; saved: ClaudeManagedAccount } | null {
  if (!login) {
    return null
  }
  const observed = observedClaudeManagedLogin(store.accounts(), account, login)
  if (!observed) {
    return { login, saved: account }
  }
  try {
    store.save(observed)
  } catch (error) {
    console.warn('[claude-accounts] Could not save the observed login:', error)
  }
  // Settings can commit before a listener throws.
  const saved = store.saved() ?? account
  if (saved.email !== account.email || saved.organizationUuid !== account.organizationUuid) {
    store.evict()
  }
  return { login, saved }
}

function observedClaudeManagedLogin(
  accounts: ClaudeManagedAccount[],
  account: ClaudeManagedAccount,
  login: ClaudeFolderLogin
): ClaudeManagedAccount[] | null {
  if (
    account.email === login.email &&
    account.organizationUuid === login.organizationUuid &&
    account.organizationName === login.organizationName
  ) {
    return null
  }
  const differentLogin = !isSameClaudeLogin(account, login)
  return accounts.map((entry) =>
    entry.id === account.id
      ? {
          ...entry,
          ...login,
          ...(differentLogin ? { loginChangedFromEmail: account.email } : {}),
          updatedAt: Date.now()
        }
      : entry
  )
}

export function savedClaudeManagedAccountSummary(
  account: ClaudeManagedAccount,
  names: ManagedAccountDisplayNames | undefined
): ClaudeManagedAccountSummary {
  const displayName = getManagedAccountDisplayName(names, 'claude', account.id)
  return {
    id: account.id,
    email: account.email,
    ...(displayName ? { displayName } : {}),
    managedAuthRuntime: account.managedAuthRuntime ?? 'host',
    wslDistro: account.wslDistro ?? null,
    authMethod: account.authMethod ?? 'unknown',
    organizationUuid: account.organizationUuid ?? null,
    organizationName: account.organizationName ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastAuthenticatedAt: account.lastAuthenticatedAt,
    ...(account.loginChangedFromEmail
      ? { loginChangedFromEmail: account.loginChangedFromEmail }
      : {})
  }
}

/** Flags a signed-in account whose login another signed-in account on the same runtime also holds. */
export function markDuplicateClaudeLogin(
  account: ClaudeManagedAccountSummary,
  index: number,
  all: readonly ClaudeManagedAccountSummary[]
): ClaudeManagedAccountSummary {
  const twin = all.find(
    (other, otherIndex) =>
      otherIndex !== index &&
      !account.needsSignIn &&
      !other.needsSignIn &&
      (other.managedAuthRuntime ?? 'host') === (account.managedAuthRuntime ?? 'host') &&
      claudeAccountDistroKey(other.wslDistro) === claudeAccountDistroKey(account.wslDistro) &&
      isSameClaudeLogin(other, account)
  )
  return twin ? { ...account, duplicateOfAccountId: twin.id } : account
}
