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
  // Its setup token outranks whatever login the folder holds.
  if (account.setupTokenAddedAt) {
    return true
  }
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

/** Resolve a host account summary from its observed folder login without overwriting mismatches. */
export function resolveObservedClaudeFolderSummary(
  account: ClaudeManagedAccount,
  home: string,
  login: ClaudeFolderLogin,
  deps: {
    accounts: ClaudeManagedAccount[]
    names: ManagedAccountDisplayNames | undefined
    saveSettings: (patch: { claudeManagedAccounts: ClaudeManagedAccount[] }) => void
    findAccount: (id: string) => ClaudeManagedAccount | undefined
    evictCache: (id: string) => void
  }
): ClaudeManagedAccountSummary {
  const base = savedClaudeManagedAccountSummary(account, deps.names)
  if (!isClaudeFolderLoginForAccount(deps.accounts, account, login)) {
    return {
      ...base,
      home,
      needsSignIn: true,
      mismatchedLogin: {
        email: login.email,
        organizationUuid: login.organizationUuid,
        organizationName: login.organizationName
      }
    }
  }
  const metadataChanged =
    account.email !== login.email ||
    account.organizationUuid !== login.organizationUuid ||
    account.organizationName !== login.organizationName
  if (!metadataChanged) {
    return { ...base, ...login, home }
  }
  const observed = deps.accounts.map((entry) =>
    entry.id === account.id ? { ...entry, ...login, updatedAt: Date.now() } : entry
  )
  try {
    deps.saveSettings({ claudeManagedAccounts: observed })
  } catch (error) {
    console.warn('[claude-accounts] Could not save the observed login:', error)
  }
  // Settings can commit before a listener throws.
  const saved = deps.findAccount(account.id) ?? account
  if (saved.email !== account.email || saved.organizationUuid !== account.organizationUuid) {
    deps.evictCache(account.id)
  }
  return { ...savedClaudeManagedAccountSummary(saved, deps.names), ...login, home }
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
    ...(account.setupTokenAddedAt ? { setupTokenAddedAt: account.setupTokenAddedAt } : {})
  }
}
