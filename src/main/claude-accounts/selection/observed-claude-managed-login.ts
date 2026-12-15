import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import type { ClaudeFolderLogin } from '../sign-in/claude-account-folder'
import type { ClaudeAccountStore } from './claude-account-selection'
import { saveClaudeAccountSettings } from './claude-account-selection-sync'

export function sameClaudeLoginIdentity(
  account: ClaudeManagedAccount,
  login: Pick<ClaudeManagedAccount, 'email' | 'organizationUuid'>
): boolean {
  return (
    account.email === login.email &&
    (account.organizationUuid ?? null) === (login.organizationUuid ?? null)
  )
}

export function reconcileClaudeManagedLogin(
  store: ClaudeAccountStore,
  account: ClaudeManagedAccount,
  login: ClaudeFolderLogin,
  automatic: boolean
): ClaudeManagedAccount {
  const sameIdentity = sameClaudeLoginIdentity(account, login)
  if (sameIdentity && (account.organizationName ?? null) === login.organizationName) {
    return account
  }
  const claudeManagedAccounts = store
    .getSettings()
    .claudeManagedAccounts.map((entry) =>
      entry.id === account.id ? { ...entry, ...login, updatedAt: Date.now() } : entry
    )
  try {
    saveClaudeAccountSettings(store, { claudeManagedAccounts }, automatic && sameIdentity)
  } catch (error) {
    console.warn('[claude-accounts] Could not save the observed login:', error)
  }
  // Settings can commit before a listener throws.
  return (
    store.getSettings().claudeManagedAccounts.find((entry) => entry.id === account.id) ?? account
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
