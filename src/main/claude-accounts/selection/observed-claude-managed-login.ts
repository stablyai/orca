import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountDisplayName,
  type ManagedAccountDisplayNames
} from '../../../shared/agent-accounts/managed-account-display-names'
import {
  claudeAccountDistroKey,
  claudeAccountIdentityKey
} from '../../../shared/claude-account-identity'
import { isSameClaudeLogin, type ClaudeFolderLogin } from '../sign-in/claude-account-folder'

export type ClaudeAccountSettingsUpdater = (
  patch: { claudeManagedAccounts: ClaudeManagedAccount[] },
  options?: { notifyListeners?: boolean }
) => unknown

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
    const scope = {
      managedAuthRuntime: account.managedAuthRuntime ?? 'host',
      wslDistro: account.wslDistro ?? null
    }
    const key = claudeAccountIdentityKey({
      email: login.email,
      organizationUuid: login.organizationUuid,
      ...scope
    })
    const sameScope = (other: ClaudeManagedAccount) =>
      (other.managedAuthRuntime ?? 'host') === scope.managedAuthRuntime &&
      (scope.managedAuthRuntime !== 'wsl' ||
        claudeAccountDistroKey(other.wslDistro) === claudeAccountDistroKey(scope.wslDistro))
    if (
      accounts.some(
        (other) =>
          other.id !== account.id &&
          sameScope(other) &&
          ((key && claudeAccountIdentityKey(other) === key) ||
            (Boolean(other.organizationUuid) && isSameClaudeLogin(other, login)))
      )
    ) {
      return false
    }
  }
  return true
}

function saveObservedAccounts(
  save: ClaudeAccountSettingsUpdater,
  claudeManagedAccounts: ClaudeManagedAccount[],
  options?: { notifyListeners?: boolean }
): void {
  try {
    save({ claudeManagedAccounts }, options)
  } catch (error) {
    console.warn('[claude-accounts] Could not save the observed login:', error)
  }
}

export function learnClaudeAccountIdentity(
  accountId: string,
  login: ClaudeFolderLogin,
  deps: {
    savedAccounts: () => readonly ClaudeManagedAccount[]
    saveAccounts?: (claudeManagedAccounts: ClaudeManagedAccount[]) => void
  }
): void {
  if (!deps.saveAccounts) {
    return
  }
  const accounts = deps.savedAccounts()
  const account = accounts.find((entry) => entry.id === accountId)
  if (
    !account ||
    account.signedOutAt !== undefined ||
    !isClaudeFolderLoginForAccount(accounts, account, login)
  ) {
    return
  }
  const accountUuid = !account.accountUuid?.trim() ? login.accountUuid?.trim() || null : null
  const organizationUuid = !account.organizationUuid?.trim()
    ? login.organizationUuid?.trim() || null
    : null
  if (!accountUuid && !organizationUuid) {
    return
  }
  const observed = accounts.map((entry) =>
    entry.id === accountId
      ? {
          ...entry,
          ...(accountUuid && { accountUuid }),
          ...(organizationUuid && { organizationUuid })
        }
      : entry
  )
  try {
    deps.saveAccounts(observed)
  } catch (error) {
    console.warn('[claude-accounts] Could not save the observed login:', error)
  }
}

/** Resolve a host account summary from its observed folder login without overwriting mismatches. */
export function resolveObservedClaudeFolderSummary(
  account: ClaudeManagedAccount,
  home: string,
  login: ClaudeFolderLogin,
  deps: {
    accounts: ClaudeManagedAccount[]
    names: ManagedAccountDisplayNames | undefined
    saveSettings: ClaudeAccountSettingsUpdater
    findAccount: (id: string) => ClaudeManagedAccount | undefined
    evictCache: (id: string) => void
  }
): ClaudeManagedAccountSummary {
  const base = savedClaudeManagedAccountSummary(account, deps.names)
  const observedSummary = {
    email: login.email,
    organizationUuid: login.organizationUuid,
    organizationName: login.organizationName
  }
  if (!isClaudeFolderLoginForAccount(deps.accounts, account, login)) {
    return { ...base, home, needsSignIn: true, mismatchedLogin: observedSummary }
  }
  const metadataChanged =
    account.email !== login.email ||
    account.organizationUuid !== login.organizationUuid ||
    account.organizationName !== login.organizationName
  const accountUuid =
    !account.accountUuid?.trim() && account.signedOutAt === undefined
      ? login.accountUuid?.trim() || null
      : null
  if (!metadataChanged && !accountUuid) {
    return { ...base, ...observedSummary, home }
  }
  const observed = deps.accounts.map((entry) =>
    entry.id === account.id
      ? {
          ...entry,
          ...(metadataChanged && { ...observedSummary, updatedAt: Date.now() }),
          ...(accountUuid && { accountUuid })
        }
      : entry
  )
  saveObservedAccounts(
    deps.saveSettings,
    observed,
    metadataChanged ? undefined : { notifyListeners: false }
  )
  if (!metadataChanged) {
    return { ...base, ...observedSummary, home }
  }
  // Settings can commit before a listener throws.
  const saved = deps.findAccount(account.id) ?? account
  if (saved.email !== account.email || saved.organizationUuid !== account.organizationUuid) {
    deps.evictCache(account.id)
  }
  return { ...savedClaudeManagedAccountSummary(saved, deps.names), ...observedSummary, home }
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
