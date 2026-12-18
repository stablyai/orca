import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import { claudeAccountIdentityKey } from '../../../shared/claude-account-identity'
import { isSameClaudeLogin, type ClaudeFolderLogin } from '../sign-in/claude-account-folder'

/** Whether a folder login belongs to `account` rather than another identity or saved row. */
export function isClaudeFolderLoginForAccount(
  accounts: readonly ClaudeManagedAccount[],
  account: ClaudeManagedAccount,
  login: ClaudeFolderLogin
): boolean {
  if (!isSameClaudeLogin(account, login)) {
    return false
  }
  if (!account.organizationUuid && login.organizationUuid) {
    const key = claudeAccountIdentityKey({
      email: login.email,
      organizationUuid: login.organizationUuid,
      managedAuthRuntime: account.managedAuthRuntime ?? 'host',
      wslDistro: account.wslDistro ?? null
    })
    if (
      key &&
      accounts.some((other) => other.id !== account.id && claudeAccountIdentityKey(other) === key)
    ) {
      return false
    }
  }
  return true
}

export function observedClaudeManagedLogin(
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
