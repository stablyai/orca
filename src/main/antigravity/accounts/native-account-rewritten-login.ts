import { randomUUID } from 'node:crypto'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '#shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  resolveCredentialEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import type { AntigravityLoginResolver } from './native-account-state'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'

/** Saving agy's current login. `keepUnidentified`: saves one without an id_token or stored email.
 *  `replacing`: the saved account a sign-in replaced in agy's login; while it is selected, the
 *  saved login takes over the selection so launches don't restore the one signed in over. */
export type AntigravityLoginSaveOptions = { keepUnidentified?: boolean; replacing?: string }

/** Moves the selection from the account a sign-in replaced to the login it saved. */
export function takeOverReplacedSelection(
  vault: AntigravityAccountVault,
  savedId: string | undefined,
  replacing: string | undefined
): boolean {
  if (!savedId || !replacing || vault.selectedAccountId !== replacing || savedId === replacing) {
    return false
  }
  vault.selectedAccountId = savedId
  return true
}

export async function saveAntigravityLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  options: AntigravityLoginSaveOptions | undefined,
  deps: {
    store: AntigravityAccountStore
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
    now: () => number
    resolveLogin: AntigravityLoginResolver
    updateSnapshot: (vault: AntigravityAccountVault, current: AntigravityNativeCredential) => void
    logins: {
      savedAs: (
        vault: AntigravityAccountVault,
        accountId: string | undefined,
        replacing: string | undefined,
        identified?: AntigravityNativeCredential
      ) => Promise<boolean>
      applyVerified: (
        vault: AntigravityAccountVault,
        current?: AntigravityNativeCredential
      ) => { changed: boolean; finish: () => void }
    }
  }
): Promise<{
  vault: AntigravityAccountVault
  current: AntigravityNativeCredential
  savedId: string | null
}> {
  const initial = deps.resolveLogin(vault.accounts, current)
  if (initial.status === 'ambiguous') {
    throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
  }
  if (initial.status === 'match') {
    return deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      const resolved = deps.resolveLogin(latest.accounts, current)
      if (resolved.status === 'ambiguous') {
        throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
      }
      if (resolved.status === 'match') {
        const savedChanged = await deps.logins.savedAs(
          latest,
          resolved.account.id,
          options?.replacing,
          current
        )
        const applied = deps.logins.applyVerified(latest, current)
        if (savedChanged || applied.changed) {
          await deps.store.write(latest)
        }
        applied.finish()
        return { vault: latest, current, savedId: resolved.account.id }
      }
      return { vault: latest, current, savedId: null }
    })
  }
  const email = current.identity ? current.identity.email : resolveCredentialEmail(current)
  const subject = current.identity?.subject ?? null
  if (!current.identity && !email && options?.keepUnidentified !== true) {
    throw new Error(
      "Orca can't tell which Google account agy is signed in to. Run agy once, then save again."
    )
  }
  return deps.withVaultWrite(async () => {
    const latest = await deps.store.read()
    const existing = deps.resolveLogin(latest.accounts, current)
    if (existing.status === 'ambiguous') {
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    }
    if (existing.status === 'none') {
      const timestamp = deps.now()
      latest.accounts.push({
        id: randomUUID(),
        email,
        subject,
        authMethod: current.authMethod,
        credentials: current.contents,
        createdAt: timestamp,
        updatedAt: timestamp
      })
    }
    deps.updateSnapshot(latest, current)
    const after = deps.resolveLogin(latest.accounts, current)
    const keptId = after.status === 'match' ? after.account.id : undefined
    await deps.logins.savedAs(latest, keptId, options?.replacing, current)
    const applied = deps.logins.applyVerified(latest, current)
    await deps.store.write(latest)
    applied.finish()
    return { vault: latest, current, savedId: keptId ?? null }
  })
}

type SavedRow = AntigravityAccountVault['accounts'][number]

export function privateLoginRow(
  vault: AntigravityAccountVault,
  login: AntigravityNativeCredential,
  requested?: SavedRow
): SavedRow | null {
  const { authMethod, contents: credentials } = login
  const subject = login.identity?.subject ?? null
  const email = login.identity?.email ?? resolveCredentialEmail(login)
  const matches = (row: SavedRow) =>
    row.authMethod === authMethod &&
    (subject && row.subject
      ? row.subject === subject
      : !!email && email.toLowerCase() === resolveStoredAntigravityEmail(row)?.toLowerCase())

  let row: SavedRow | undefined
  if (requested) {
    const current = vault.accounts.find(({ id }) => id === requested.id)
    if (!current || current.credentials !== requested.credentials) {
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    }
    if (current.subject || resolveStoredAntigravityEmail(current)) {
      if (!matches(current)) {
        return null
      }
      row = current
    }
  } else {
    const candidates = vault.accounts.filter(matches)
    const byId = candidates.filter((candidate) => subject && candidate.subject === subject)
    const matching = byId.length ? byId : candidates
    if (matching.length === 1) {
      row = matching[0]
    }
  }

  const now = Date.now()
  if (!row) {
    row = {
      id: randomUUID(),
      email,
      subject,
      authMethod,
      credentials,
      createdAt: now,
      updatedAt: now
    }
    vault.accounts.push(row)
  } else {
    row.credentials = credentials
    row.email = email ?? row.email
    row.subject = subject ?? row.subject
    row.updatedAt = Math.max(now, row.updatedAt + 1)
    delete row.signedOutAt
  }
  return row
}
