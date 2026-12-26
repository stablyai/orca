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
  if (!login.organizationUuid || (account.organizationUuid && account.email === login.email)) {
    return true
  }
  const key = claudeAccountIdentityKey({ ...account, ...login })
  return (
    !key ||
    key === claudeAccountIdentityKey(account) ||
    !accounts.some((other) => other.id !== account.id && claudeAccountIdentityKey(other) === key)
  )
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
  const { email, organizationUuid, organizationName } = login
  const shown = { email, organizationUuid, organizationName }
  if (!isClaudeFolderLoginForAccount(deps.accounts, account, login)) {
    return {
      ...base,
      home,
      needsSignIn: true,
      mismatchedLogin: shown
    }
  }
  const metadataChanged =
    account.email !== login.email ||
    account.organizationUuid !== login.organizationUuid ||
    account.organizationName !== login.organizationName
  if (!metadataChanged) {
    return { ...base, ...shown, home }
  }
  const observed = deps.accounts.map((entry) =>
    entry.id === account.id ? { ...entry, ...shown, updatedAt: Date.now() } : entry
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
  return { ...savedClaudeManagedAccountSummary(saved, deps.names), ...shown, home }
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

export function listClaudeAccountSummaries(
  accounts: ClaudeManagedAccount[],
  summarize: (account: ClaudeManagedAccount) => ClaudeManagedAccountSummary,
  names: ManagedAccountDisplayNames | undefined
): ClaudeManagedAccountSummary[] {
  return accounts
    .map((account): ClaudeManagedAccountSummary => {
      try {
        return summarize(account)
      } catch (error) {
        console.warn('[claude-accounts] Could not read account folder:', error)
        return { ...savedClaudeManagedAccountSummary(account, names), needsSignIn: true }
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}
