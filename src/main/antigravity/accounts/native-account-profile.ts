import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import { AGY_HOST_SELECTION } from './agy-account-selection'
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
import type { AntigravityNativeCredential } from '../credentials/native-credential-codec'
import { antigravityEmailLoginMatches, resolveAntigravityLogin } from './native-account-match'
import type { AntigravityLoginReader, AntigravityQuietRead } from './native-account-login-view'
import { antigravityAccountState, removeAntigravityVaultAccount } from './native-account-state'

export type ProfileBackend = NativeBackend & { readForImport?: NativeBackend['read'] }

export function computerLoginOwner(
  vault: AntigravityAccountVault,
  login: AntigravityNativeCredential
) {
  const owner = resolveAntigravityLogin(vault.accounts, login)
  if (owner.status !== 'match') {
    return null
  }
  // A matching refresh token cannot override a contradictory email.
  if (
    !login.identity &&
    login.credentialEmail &&
    !antigravityEmailLoginMatches(owner.account, login)
  ) {
    return null
  }
  return owner.account
}

type ClickRead = Awaited<ReturnType<AntigravityLoginReader['readOnClick']>>

export async function systemLogin(
  store: AntigravityAccountStore,
  backend: ProfileBackend,
  logins: AntigravityLoginReader,
  now: () => number,
  explicit?: ClickRead
) {
  const quiet = explicit ? undefined : await backend.readWithoutPrompt?.()
  const vault = await store.read()
  const read = async () => {
    if (!explicit && quiet && 'fingerprint' in quiet) {
      return logins.listed(vault, quiet.fingerprint, false, quiet.createdAt)
    }
    if (explicit) {
      await logins.checkClick(explicit)
    }
    const { current, fingerprint, createdAt } = explicit ?? (await logins.read(quiet))
    if (explicit && current) {
      logins.note(fingerprint, current, createdAt)
      const applied = logins.applyVerified(vault, current)
      if (applied.changed) {
        await store.write(vault)
      }
      applied.finish()
    }
    return current && logins.view(vault, current)
  }
  return { vault, state: antigravityAccountState(vault, await read(), false, now()) }
}

export function privateAccountLogin(vault: AntigravityAccountVault) {
  const row = vault.accounts.find((account) => account.id === vault.selectedAccountId)
  if (!row || row.profileOwnerMismatch || (row.signedOutAt ?? -1) >= row.updatedAt) {
    return null
  }
  const { id: accountId, email, subject, authMethod } = row
  return { accountId, email, subject, authMethod }
}

export async function chatSignInAccountId(
  store: AntigravityAccountStore,
  intent?: string,
  accountId?: string
): Promise<string | undefined> {
  if (accountId || intent === 'changeAccount') {
    return accountId
  }
  const vault = await store.read()
  const row = vault.accounts.find((account) => account.id === vault.selectedAccountId)
  return row && (row.profileOwnerMismatch || (row.signedOutAt ?? -1) >= row.updatedAt)
    ? row.id
    : undefined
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
      !selected.profileOwnerMismatch &&
      selected.updatedAt > (selected.signedOutAt ?? -1) &&
      eligible?.() &&
      (await guard.prepare())
    if (!commit || !eligible?.()) {
      countAgy('stale_choice')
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
      countAgy(id === null ? 'default' : 'selected')
      switched?.(previous)
    }
  }
  return vault
}

const PROFILE_MISMATCH =
  'This account was signed in as someone else in a terminal — choose Sign in again in AI Accounts.'

type ProfileAccess = {
  store: AntigravityAccountStore
  backend: ProfileBackend
  logins: AntigravityLoginReader
}

class ImportQuestion extends Error {
  constructor(readonly entry: AntigravityQuietRead) {
    super()
  }
}

export class AntigravityProfileMismatchError extends Error {}

export async function prepareAccountProfile(
  userData: string,
  id: string,
  access: ProfileAccess,
  now: () => number,
  purpose: 'chat' | 'terminal' | undefined,
  locked: <T>(operation: () => Promise<T>) => Promise<T>
) {
  try {
    const prepare = (answer?: ClickRead | null) =>
      locked(() => syncAccountProfile(userData, id, access, now, purpose, answer))
    const dir = await prepare().catch(async (error: unknown) => {
      if (!(error instanceof ImportQuestion)) {
        throw error
      }
      // Release both locks before macOS asks, then validate the row, folder and entry again.
      const answer = await access.logins.readOnClick(error.entry).catch(() => null)
      return prepare(answer)
    })
    countAgy('prepared')
    return dir
  } catch (error) {
    countAgy('failed')
    throw error
  }
}

async function syncAccountProfile(
  userData: string,
  id: string,
  { store, backend, logins }: ProfileAccess,
  now: () => number,
  purpose: 'chat' | 'terminal' | undefined,
  answer?: ClickRead | null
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
    const selecting = purpose === undefined
    let verified: ReturnType<AntigravityLoginReader['applyVerified']> | undefined
    const next = await syncProfileCredential(
      profileDir,
      row,
      async (hasLogin) => {
        let current
        if (backend.readWithoutPrompt) {
          // A background start seeds the folder from the vault. A click can still import later.
          if (!selecting) {
            return null
          }
          const quiet = await backend.readWithoutPrompt().catch(() => null)
          if (!quiet || answer === null || (answer && !('fingerprint' in quiet))) {
            return null
          }
          if ('fingerprint' in quiet) {
            if (vault.verifiedLogin?.fingerprint === quiet.fingerprint) {
              return null
            }
            if (!answer) {
              const signedOut = (row.signedOutAt ?? -1) >= row.updatedAt
              if (logins.asking || (!signedOut && logins.refusedRead(quiet.fingerprint))) {
                return null
              }
              throw new ImportQuestion(quiet)
            }
            if (answer.fingerprint !== quiet.fingerprint || answer.revision !== logins.rewrites) {
              return null
            }
            current = answer.current
            logins.note(answer.fingerprint, current, answer.createdAt)
            verified = logins.applyVerified(vault, current ?? undefined)
          } else {
            current = quiet.credential
          }
        } else {
          if (hasLogin) {
            return null
          }
          if (!backend.readForImport) {
            throw new Error('The computer’s Antigravity login could not be read.')
          }
          current = await backend.readForImport()
        }
        return current && computerLoginOwner(vault, current) === row ? current : null
      },
      selecting
    )
    if (next === 'mismatch') {
      countAgy('identity_mismatch')
      if (!row.profileOwnerMismatch) {
        row.profileOwnerMismatch = true
        await store.write(vault)
      }
      throw new AntigravityProfileMismatchError(PROFILE_MISMATCH)
    }
    const changed = next && (next.contents !== row.credentials || row.profileOwnerMismatch)
    if (changed) {
      row.credentials = next.contents
      row.updatedAt = Math.max(row.updatedAt + 1, now())
      delete row.signedOutAt
    }
    if (changed || row.profileOwnerMismatch || verified?.changed) {
      delete row.profileOwnerMismatch
      await store.write(vault)
    }
    verified?.finish()
    if (purpose === 'terminal') {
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
  const { removeAccountChatLogins } = await import('../sessions/removed-account-chat-logins')
  let accounts: AntigravityAccountVault['accounts'] = []
  const vault = await withAntigravityProfileLock(antigravityProfileDir(userData, id), () =>
    removeAntigravityVaultAccount(store, id, undefined, (before) => {
      accounts = before
      return removeProfileCredentials(userData, id)
    })
  )
  return { vault, removeCopies: () => removeAccountChatLogins(userData, id, accounts) }
}

export function profileUsageRead(
  root: string,
  row: StoredAntigravityAccount,
  activeAccountId: string | null
) {
  const revision = AGY_HOST_SELECTION.selectionRevision()
  return { root, row, activeAccountId, revision, credentials: row.credentials }
}

export type ProfileUsageRead = ReturnType<typeof profileUsageRead> & {
  folder?: string | null
  appData?: string
}

export async function prepareProfileUsage(read: ProfileUsageRead) {
  const { ensureAntigravityProfileDir, withAntigravityProfileLock, antigravityProfileAppDataDir } =
    await import('../profiles/antigravity-profile-paths')
  const { matchesProfileOwner, withProfileCredentialFile } =
    await import('../profiles/antigravity-profile-credential')
  const { parseAntigravityNativeCredential } =
    await import('../credentials/native-credential-codec')
  const { profileDir } = await ensureAntigravityProfileDir(read.root, read.row.id)
  read.appData = antigravityProfileAppDataDir(profileDir)
  return withAntigravityProfileLock(profileDir, () =>
    withProfileCredentialFile(profileDir, async (file) => {
      const live = await file.read()
      const saved = parseAntigravityNativeCredential(read.credentials)
      if (live && !matchesProfileOwner(read.row, saved, live)) {
        throw new AntigravityProfileMismatchError(PROFILE_MISMATCH)
      }
      read.folder = live?.contents ?? null
      const expiry = saved.accessTokenExpiresAt
      return live && !(expiry && live.accessTokenExpiresAt && expiry > live.accessTokenExpiresAt)
        ? live.contents
        : read.credentials
    })
  )
}

export async function confirmProfileUsage(read: ProfileUsageRead, renewal?: string | null) {
  const { antigravityProfileDir, withAntigravityProfileLock } =
    await import('../profiles/antigravity-profile-paths')
  const { withProfileCredentialFile } = await import('../profiles/antigravity-profile-credential')
  const dir = antigravityProfileDir(read.root, read.row.id)
  return withAntigravityProfileLock(dir, () =>
    withProfileCredentialFile(dir, async (file, check) => {
      const current = (await file.read())?.contents ?? null
      if (current !== read.folder && !(read.folder === null && current === read.credentials)) {
        return false
      }
      if (renewal) {
        await check()
        await file.write(renewal, current)
        read.folder = read.credentials = renewal
      }
      return true
    })
  )
}
