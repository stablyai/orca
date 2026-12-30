import {
  AntigravityKeychainAccessError,
  withBriefKeychainAccess
} from '../credentials/native-macos-credentials'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import {
  buildAntigravityAccountUsageList,
  storedAntigravityReading,
  withStoredAntigravityReading
} from './native-account-usage-schema'
import {
  AntigravitySelectionSuperseded,
  type AntigravitySelectionGuard,
  type AntigravityAccountSwitchedCallback,
  type AntigravityCredentialBackend as NativeBackend
} from '../credentials/native-account-selection-commit'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import { resolveAntigravityLogin, antigravityEmailLoginMatches } from './native-account-match'
import { removeAntigravityVaultAccount } from './native-account-state'

export type ProfileBackend = NativeBackend & { readForImport?: NativeBackend['read'] }

export function privateAccountLogin(vault: AntigravityAccountVault) {
  const row = vault.accounts.find((account) => account.id === vault.selectedAccountId)
  if (!row || (row.signedOutAt ?? -1) >= row.updatedAt) {
    return null
  }
  const { id: accountId, email, subject, authMethod } = row
  return { accountId, email, subject, authMethod }
}

export async function selectPrivateAccount(
  store: AntigravityAccountStore,
  id: string | null,
  switched?: AntigravityAccountSwitchedCallback,
  guard?: AntigravitySelectionGuard,
  eligible?: () => boolean
) {
  const vault = await store.read()
  const selected = vault.accounts.find((account) => account.id === id)
  if (id !== null && !selected) {
    throw new Error('Antigravity account was not found.')
  }
  const previous = vault.selectedAccountId
  if (guard) {
    const commit =
      previous === guard.source &&
      id !== previous &&
      selected &&
      selected.updatedAt > (selected.signedOutAt ?? -1) &&
      eligible?.() &&
      (await guard.prepare())
    if (!commit || !eligible?.()) {
      throw new AntigravitySelectionSuperseded()
    }
    commit()
  }
  if (previous !== id || vault.pendingAutomaticSelection || vault.pendingManualSelection) {
    vault.selectedAccountId = id
    delete vault.pendingAutomaticSelection
    delete vault.pendingManualSelection
    delete vault.driftingAccountIds
    await store.write(vault)
    if (previous !== id) {
      switched?.(previous)
    }
  }
  return vault
}

class ProfileImportRequired extends Error {}

export async function prepareAccountProfile(
  userData: string,
  id: string,
  { store, backend }: { store: AntigravityAccountStore; backend: ProfileBackend },
  now: () => number,
  purpose: 'chat' | 'terminal' | undefined,
  locked: <T>(operation: () => Promise<T>) => Promise<T>
) {
  const read = async () => {
    if (!backend.readForImport) {
      throw new Error('The computer’s Antigravity login could not be read.')
    }
    return backend.readForImport()
  }
  const sync = (firstUse?: NativeBackend['read']) =>
    locked(() => syncAccountProfile(userData, id, store, now, purpose === 'terminal', firstUse))
  if (purpose === undefined) {
    return sync(read)
  }
  try {
    return await sync()
  } catch (error) {
    if (!(error instanceof ProfileImportRequired)) {
      throw error
    }
  }
  // A keychain dialog must hold neither queue. Recheck the row and folder when it answers.
  const current = await withBriefKeychainAccess(read).catch((error: unknown) => {
    if (error instanceof AntigravityKeychainAccessError && error.locked) {
      throw new Error('The macOS keychain is locked. Unlock it and try again.')
    }
    throw error
  })
  return sync(async () => current)
}

async function syncAccountProfile(
  userData: string,
  id: string,
  store: AntigravityAccountStore,
  now: () => number,
  terminal: boolean,
  read?: NativeBackend['read']
) {
  const { syncProfileCredential } = await import('../profiles/antigravity-profile-credential')
  const { ensureAntigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const vault = await store.read()
  const row = vault.accounts.find((account) => account.id === id)
  if (!row) {
    throw new Error('Antigravity account was not found.')
  }
  const { profileDir } = await ensureAntigravityProfileDir(userData, id)
  return withAntigravityProfileLock(profileDir, async () => {
    const next = await syncProfileCredential(profileDir, row, async () => {
      if (!read) {
        throw new ProfileImportRequired()
      }
      const current = await read()
      const owner = current && resolveAntigravityLogin(vault.accounts, current)
      return owner?.status === 'match' && owner.account === row ? current : null
    })
    if (next === 'mismatch') {
      if ((row.signedOutAt ?? -1) < row.updatedAt) {
        row.signedOutAt = Math.max(now(), row.updatedAt)
        await store.write(vault)
      }
      throw new Error('Sign in again with the original Antigravity account.')
    }
    if (next && next.contents !== row.credentials) {
      row.credentials = next.contents
      row.updatedAt = now()
      delete row.signedOutAt
      await store.write(vault)
    }
    if (terminal) {
      const { linkTerminalFiles } = await import('../profiles/agy-terminal-profile')
      await linkTerminalFiles(profileDir)
    }
    return profileDir
  })
}

export async function removePrivateAccount(
  userData: string,
  id: string,
  store: AntigravityAccountStore
) {
  const { antigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const { removeProfileCredentials } = await import('../profiles/antigravity-profile-credential')
  return withAntigravityProfileLock(antigravityProfileDir(userData, id), () =>
    removeAntigravityVaultAccount(store, id, undefined, () =>
      removeProfileCredentials(userData, id)
    )
  )
}

export type ProfileUsageRead = {
  id: string
  revision: number
  prepare: (id: string) => Promise<string>
  credentials: string
  assertCurrent?: () => Promise<void>
  appData?: string
  refreshed?: string | null
}

export async function prepareProfileUsage(read: ProfileUsageRead) {
  const { profileCredential } = await import('../profiles/antigravity-profile-credential')
  const source = await profileCredential(await read.prepare(read.id))
  const { antigravityProfileAppDataDir } = await import('../profiles/antigravity-profile-paths')
  read.appData = antigravityProfileAppDataDir(source.dir)
  read.credentials = source.login.contents
  read.assertCurrent = source.assertCurrent
  if (!(await profileUsageCurrent(read))) {
    throw new Error('Antigravity selection changed.')
  }
  return read
}

export async function profileUsageCurrent(read: ProfileUsageRead) {
  try {
    await read.assertCurrent?.()
    return read.revision === AGY_HOST_SELECTION.selectionRevision()
  } catch {
    return false
  }
}

export function saveProfileRenewal(
  deps: AntigravityUsageReadDeps,
  row: StoredAntigravityAccount,
  contents: string
) {
  const fresh = deps.parseCredential(contents)
  if (
    fresh.refreshToken &&
    fresh.authMethod === row.authMethod &&
    (fresh.identity && row.subject
      ? fresh.identity.subject === row.subject
      : antigravityEmailLoginMatches(row, fresh) || (!fresh.identity && !fresh.credentialEmail))
  ) {
    row.credentials = contents
    return true
  }
  return false
}

export async function recordProfileReading(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  read: ProfileUsageRead,
  limits: ProviderRateLimits,
  signal?: AbortSignal
) {
  return deps.withVaultWrite!(async () => {
    const latest = await deps.store.read()
    const row = latest.accounts.find((a) => a.id === read.id)
    const accounts = () =>
      buildAntigravityAccountUsageList(latest, target, latest.selectedAccountId)
    if (
      !row ||
      latest.selectedAccountId !== read.id ||
      row.credentials !== read.credentials ||
      (limits.status === 'ok' && !read.assertCurrent) ||
      !(await profileUsageCurrent(read))
    ) {
      return { switched: true, unconfirmed: true, account: null, accounts: accounts() }
    }
    signal?.throwIfAborted()
    const account = { id: row.id, email: row.email }
    if (read.refreshed && !saveProfileRenewal(deps, row, read.refreshed)) {
      return { switched: true, unconfirmed: true, account: null, accounts: accounts() }
    }
    let changed = Boolean(read.refreshed)
    if (
      limits.status === 'ok' &&
      (storedAntigravityReading(row, target)?.updatedAt ?? -1) < limits.updatedAt
    ) {
      delete row.signedOutAt
      row.usage = withStoredAntigravityReading(
        row,
        target,
        {
          ...limits,
          usageMetadata: { ...limits.usageMetadata, account }
        },
        'profile'
      )
      changed = true
    } else if (readingNeedsSignIn(limits)) {
      row.signedOutAt = limits.updatedAt
      changed = true
    }
    if (changed) {
      await deps.store.write(latest)
    }
    return { switched: false, account, accounts: accounts() }
  })
}
