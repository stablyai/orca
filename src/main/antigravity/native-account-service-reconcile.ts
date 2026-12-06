import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type * as loginView from './native-account-login-view'
import type * as saved from './native-account-rewritten-login'
import type * as commit from './native-account-selection-commit'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'

export function buildAntigravityUsageReadDeps(deps: {
  store: AntigravityAccountStore
  withVaultWrite: <T>(op: () => Promise<T>) => Promise<T>
  backend: commit.AntigravityCredentialBackend
  logins: loginView.AntigravityLoginReader
  accountSwitchingEnabled: () => boolean
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
  syncRefreshedCredential: (accountId: string, contents: string) => Promise<boolean>
}): AntigravityUsageReadDeps {
  return {
    store: deps.store,
    withVaultWrite: deps.withVaultWrite,
    backend: deps.backend,
    logins: deps.logins,
    accountSwitchingEnabled: deps.accountSwitchingEnabled,
    parseCredential: deps.backend.parse ?? parseAntigravityNativeCredential,
    matches: deps.matches,
    stateDirectory: () => {
      try {
        return getProfileUserDataPath()
      } catch {
        return null
      }
    },
    syncRefreshedCredential: deps.syncRefreshedCredential
  }
}

export async function reconcileAntigravityServiceState(
  deps: {
    store: AntigravityAccountStore
    logins: loginView.AntigravityLoginReader
    rewrittenLogins: saved.AntigravityRewrittenLoginIdentity
    matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
    usageReadDeps: () => AntigravityUsageReadDeps
    updateSnapshot: (
      vault: AntigravityAccountVault,
      current: AntigravityNativeCredential
    ) => boolean
  },
  selectedId?: string,
  quiet?: loginView.AntigravityQuietRead
): Promise<{ vault: AntigravityAccountVault; current: AntigravityNativeCredential | null }> {
  const native = await deps.logins.read(quiet)
  let vault = await deps.store.read()
  let current = native.current
  if (
    current &&
    !current.identity &&
    vault.accounts.some((account) => account.subject) &&
    !vault.accounts.some((account) => deps.matches(account, current!))
  ) {
    current = await deps.rewrittenLogins.identify(current, vault.accounts, deps.matches)
    // Re-read after network identity lookup so a delayed read never restores an older vault.
    vault = await deps.store.read()
  }
  deps.logins.note(native.fingerprint, current)
  if (selectedId !== undefined) {
    const selected = vault.accounts.find((account) => account.id === selectedId)
    if (!selected) {
      throw new Error('Antigravity account was not found.')
    }
    deps.usageReadDeps().parseCredential(selected.credentials)
  }
  if (current && deps.updateSnapshot(vault, current)) {
    await deps.store.write(vault)
  }
  return { vault, current }
}

export async function removeAntigravityVaultAccount(
  store: AntigravityAccountStore,
  reconcile: () => Promise<{
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential | null
  }>,
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean,
  id: string
) {
  const { vault, current } = await reconcile()
  const account = vault.accounts.find((entry) => entry.id === id)
  if (!account) {
    throw new Error('Antigravity account was not found.')
  }
  if (current && matches(account, current)) {
    throw new Error('Switch agy to another account before removing the one it is signed in to.')
  }
  vault.accounts = vault.accounts.filter((entry) => entry.id !== id)
  vault.selectedAccountId = vault.selectedAccountId === id ? null : vault.selectedAccountId
  await store.write(vault)
  return { vault, current }
}

export async function selectAntigravityServiceAccount(
  id: string,
  switched: commit.AntigravityAccountSwitchedCallback | undefined,
  guard: commit.AntigravitySelectionGuard | undefined,
  deps: {
    store: AntigravityAccountStore
    backend: commit.AntigravityCredentialBackend
    logins: loginView.AntigravityLoginReader
    reconcile: (id: string) => Promise<commit.AntigravityAccountLogin>
    usageReadDeps: () => AntigravityUsageReadDeps
    now: () => number
    stillIdle: () => boolean
    matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
    updateSnapshot: (
      vault: AntigravityAccountVault,
      current: AntigravityNativeCredential
    ) => boolean
  }
): Promise<commit.AntigravityAccountLogin> {
  const selectionCommit = await import('./native-account-selection-commit')
  const runCommit = async () => {
    const login = guard
      ? { vault: await deps.store.read(), current: await deps.backend.read() }
      : await deps.reconcile(id)
    return selectionCommit.commitAntigravityAccountSelection(id, login, switched, guard, {
      ...deps.usageReadDeps(),
      now: deps.now,
      stillIdle: deps.stillIdle,
      switchNative: (selected, current, wrote, beforeWrite) =>
        selectionCommit.writeAndVerifyAntigravitySelection(
          deps.backend,
          selected,
          current,
          deps.matches,
          deps.logins,
          wrote,
          beforeWrite
        ),
      updateSnapshot: deps.updateSnapshot
    })
  }
  if (!guard) {
    return runCommit()
  }
  return selectionCommit.runBriefKeychainSelection(deps.logins, runCommit)
}

export function buildAntigravityServiceSummary(
  vault: AntigravityAccountVault,
  login: loginView.AntigravityLoginView | 'unread' | null,
  accountSwitchingEnabled: () => boolean,
  launchRestore: unknown,
  now: number,
  orderVault: (vault: AntigravityAccountVault, enabled: boolean) => AntigravityAccountVault,
  projectState: (
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null,
    restores: boolean,
    now: number
  ) => AntigravityAccountState
) {
  return projectState(
    orderVault(vault, accountSwitchingEnabled()),
    login,
    Boolean(launchRestore),
    now
  )
}

export async function readAntigravityVaultSelection(
  store: AntigravityAccountStore,
  accountSwitchingEnabled: () => boolean,
  orderVault: (vault: AntigravityAccountVault, enabled: boolean) => AntigravityAccountVault
): Promise<{ selectedAccountId: string | null; accountIds: string[] }> {
  const ordered = orderVault(await store.read(), accountSwitchingEnabled())
  return {
    selectedAccountId: ordered.selectedAccountId,
    accountIds: ordered.accounts.map(({ id }) => id)
  }
}

export async function listAntigravityServiceAccounts(deps: {
  prompting: number
  store: AntigravityAccountStore
  backend: commit.AntigravityCredentialBackend
  logins: loginView.AntigravityLoginReader
  accountSwitchingEnabled: () => boolean
  launchRestore: unknown
  now: () => number
  orderVault: (vault: AntigravityAccountVault, enabled: boolean) => AntigravityAccountVault
  projectState: (
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null,
    restores: boolean,
    now: number
  ) => AntigravityAccountState
  reconcile: (
    id?: string,
    quiet?: loginView.AntigravityQuietRead
  ) => Promise<commit.AntigravityAccountLogin>
  serialize: <T>(operation: () => Promise<T>, mayPrompt?: boolean) => Promise<T>
}): Promise<AntigravityAccountState> {
  const summarize = (
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null
  ) =>
    buildAntigravityServiceSummary(
      vault,
      login,
      deps.accountSwitchingEnabled,
      deps.launchRestore,
      deps.now(),
      deps.orderVault,
      deps.projectState
    )
  const listKeychain = async (fingerprint: string, persist: boolean) => {
    const vault = await deps.store.read()
    return summarize(vault, await deps.logins.listed(vault, fingerprint, persist))
  }
  const early = deps.prompting > 0 ? await deps.backend.readWithoutPrompt?.() : undefined
  if (early && 'fingerprint' in early) {
    return listKeychain(early.fingerprint, false)
  }
  return deps.serialize(async () => {
    const quiet = await deps.backend.readWithoutPrompt?.()
    if (quiet && 'fingerprint' in quiet) {
      return listKeychain(quiet.fingerprint, true)
    }
    const { vault, current } = await deps.reconcile(undefined, quiet)
    return summarize(vault, current ? deps.logins.view(vault, current) : null)
  }, false)
}
