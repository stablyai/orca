import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import { isSameClaudeLogin, type ClaudeFolderLogin } from '../sign-in/claude-account-folder'

/** An account folder's login, recording what Claude changed about it (an organization's name, say).
 *  A terminal's `/login` as someone else never renames the account: that would lose one login from
 *  the list or show another twice, so the folder reads as signed out until it signs in as itself. */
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
  if (!login || !isSameClaudeLogin(account, login)) {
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
  return accounts.map((entry) =>
    entry.id === account.id ? { ...entry, ...login, updatedAt: Date.now() } : entry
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
    lastAuthenticatedAt: account.lastAuthenticatedAt
  }
}
