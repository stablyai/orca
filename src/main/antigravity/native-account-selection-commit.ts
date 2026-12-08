import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT, markPublishedError } from './native-file-credential-stage'
import { AntigravityKeychainAccessError, withBriefKeychainAccess } from './native-macos-credentials'
export type AntigravityAccountSwitchDetails = {
  /** Native saved account displaced by the write, or null when unsigned/unsaved. */
  displacedNativeAccountId: string | null
  /** Saved selection before this operation. */
  previousSelectedAccountId: string | null
  /** True when agy's native login was written (or publication started). */
  wroteNative: boolean
}
export type AntigravityAccountSwitchedCallback = (
  previous: string | null,
  details?: AntigravityAccountSwitchDetails
) => void
export class AntigravitySelectionSuperseded extends Error {}

export function runBriefKeychainSelection<T>(
  logins: { briefAccessFailed: boolean },
  run: () => Promise<T>
): Promise<T> {
  return withBriefKeychainAccess(run).catch((error: unknown) => {
    logins.briefAccessFailed ||= error instanceof AntigravityKeychainAccessError
    throw error
  })
}

export function isDefinitePrePublishFailure(error: unknown): boolean {
  if (error instanceof Error && 'published' in error && error.published === true) {
    return false
  }
  return (
    error instanceof AntigravitySelectionSuperseded ||
    error instanceof AntigravityKeychainAccessError ||
    (error instanceof Error && error.message === ANTIGRAVITY_CREDENTIAL_CONFLICT)
  )
}
export type AntigravitySelectionGuard = {
  source: string
  prepare: () => Promise<(() => void) | undefined>
}
export type AntigravityCredentialBackend = AntigravityUsageReadDeps['backend'] & {
  parse?(contents: string): AntigravityNativeCredential
  write(contents: string, expected: string | null, beforeWrite?: () => void): Promise<void>
  /** Prompt-free publication that honors beforeWrite at the credential boundary. */
  automaticSelection?: () => Promise<boolean>
}
export type AntigravityAccountLogin = {
  vault: AntigravityAccountVault
  current: AntigravityNativeCredential | null
}

export async function writeAntigravitySelectionCredential(
  backend: AntigravityCredentialBackend,
  selected: StoredAntigravityAccount,
  current: AntigravityNativeCredential | null,
  wrote?: () => void,
  beforeWrite?: () => void
): Promise<void> {
  try {
    await backend.write(selected.credentials, current?.contents ?? null, beforeWrite)
  } catch (error) {
    if (error instanceof Error && 'published' in error && error.published === true) {
      wrote?.()
    }
    throw error
  }
  wrote?.()
}

export async function writeAndVerifyAntigravitySelection(
  backend: AntigravityCredentialBackend,
  selected: StoredAntigravityAccount,
  current: AntigravityNativeCredential | null,
  matches: (account: StoredAntigravityAccount, login: AntigravityNativeCredential) => boolean,
  logins: {
    read: () => Promise<{
      current: AntigravityNativeCredential | null
      fingerprint: string | null
      createdAt?: string
    }>
    note: (
      fingerprint: string | null,
      login: AntigravityNativeCredential | null,
      createdAt?: string
    ) => void
  },
  wrote?: () => void,
  beforeWrite?: () => void
): Promise<AntigravityNativeCredential> {
  let didWrite = false
  if (!current || !matches(selected, current)) {
    await writeAntigravitySelectionCredential(backend, selected, current, wrote, beforeWrite)
    didWrite = true
  }
  try {
    const { current: readback, fingerprint, createdAt } = await logins.read()
    logins.note(fingerprint, readback, createdAt)
    if (!readback || !matches(selected, readback)) {
      throw new Error(
        'Antigravity account switching could not be verified; refresh before retrying.'
      )
    }
    return readback
  } catch (error) {
    throw didWrite ? markPublishedError(error) : error
  }
}

export async function switchAntigravityNativeAndClearStaleCache(
  deps: Pick<AntigravityUsageReadDeps, 'store' | 'withVaultWrite' | 'matches'> & {
    backend: AntigravityCredentialBackend
    logins: Parameters<typeof writeAndVerifyAntigravitySelection>[4]
  },
  selected: StoredAntigravityAccount,
  current: AntigravityNativeCredential | null,
  wrote?: () => void,
  beforeWrite?: () => void
): Promise<AntigravityNativeCredential> {
  try {
    return await writeAndVerifyAntigravitySelection(
      deps.backend,
      selected,
      current,
      deps.matches,
      deps.logins,
      wrote,
      beforeWrite
    )
  } catch (error) {
    if (error instanceof Error && 'published' in error && error.published === true) {
      deps.logins.note(null, null)
      const runWrite = deps.withVaultWrite ?? ((op: () => Promise<void>) => op())
      await runWrite(async () => {
        const latest = await deps.store.read()
        if (latest.verifiedLogin) {
          delete latest.verifiedLogin
          await deps.store.write(latest)
        }
      }).catch(() => undefined)
    }
    throw error
  }
}

export function requireVerifiedLogin(result: AntigravityAccountLogin): AntigravityAccountLogin {
  if (result.vault.pendingAutomaticSelection) {
    throw new Error('Antigravity account switching could not be verified; refresh before retrying.')
  }
  return result
}
export async function commitAntigravityAccountSelection(
  id: string,
  { vault, current }: AntigravityAccountLogin,
  switched: AntigravityAccountSwitchedCallback | undefined,
  guard: AntigravitySelectionGuard | undefined,
  deps: AntigravityUsageReadDeps & {
    now: () => number
    stillIdle: () => boolean
    switchNative: (
      selected: StoredAntigravityAccount,
      current: AntigravityNativeCredential | null,
      wrote?: () => void,
      beforeWrite?: () => void
    ) => Promise<AntigravityNativeCredential>
    updateSnapshot: (vault: AntigravityAccountVault, readback: AntigravityNativeCredential) => void
  }
): Promise<AntigravityAccountLogin> {
  const selected = vault.accounts.find((account) => account.id === id)
  if (!selected) {
    throw new Error('Antigravity account was not found.')
  }
  const previousSelected = vault.selectedAccountId ?? null
  const previousNative = current
    ? (vault.accounts.find((account) => deps.matches(account, current))?.id ?? null)
    : null
  let reported = false
  const wrote = () => {
    reported = true
    switched?.(previousSelected === id ? previousNative : previousSelected, {
      displacedNativeAccountId: previousNative,
      previousSelectedAccountId: previousSelected,
      wroteNative: true
    })
  }
  let beforeWrite: (() => void) | undefined
  let publishing = false
  if (guard) {
    const pending = vault.pendingAutomaticSelection || !current
    if (
      !deps.accountSwitchingEnabled() ||
      pending ||
      !deps.stillIdle() ||
      deps.matches(selected, current)
    ) {
      throw new AntigravitySelectionSuperseded()
    }
    deps.parseCredential(selected.credentials)
    const { source } = guard
    const sourceAccount = vault.accounts.find((account) => account.id === source)
    const initialGrant = antigravityOAuthGrant(current)
    const sourceMatchesInitial =
      previousNative === source &&
      Boolean(sourceAccount) &&
      initialGrant !== undefined &&
      initialGrant === antigravityOAuthGrant(deps.parseCredential(sourceAccount!.credentials))
    const commit = sourceMatchesInitial && deps.stillIdle() && (await guard.prepare())
    if (!commit || !deps.accountSwitchingEnabled()) {
      throw new AntigravitySelectionSuperseded()
    }
    await deps.store.write({ ...vault, pendingAutomaticSelection: id })
    beforeWrite = () => {
      if (!deps.accountSwitchingEnabled() || !deps.stillIdle()) {
        throw new AntigravitySelectionSuperseded()
      }
      commit()
      publishing = true
    }
  }
  const readback = await deps
    .switchNative(selected, current, wrote, beforeWrite)
    .catch(async (error: unknown) => {
      if (guard && (!publishing || (!reported && isDefinitePrePublishFailure(error)))) {
        await deps.store.write(vault)
      } else if (guard && publishing && !reported) {
        wrote()
      }
      throw error
    })
  const latest = await deps.store.read()
  if (!latest.accounts.some((account) => account.id === id && deps.matches(account, readback))) {
    throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
  }
  const latestPrevious = latest.selectedAccountId ?? null
  latest.selectedAccountId = id
  delete latest.pendingAutomaticSelection
  deps.updateSnapshot(latest, readback)
  deps.logins.syncVerifiedLogin?.(latest)
  await deps.store.write(latest)
  if (!reported && latestPrevious !== id) {
    switched?.(latestPrevious)
  }
  return { vault: latest, current: readback }
}
export function reconcilePendingAntigravitySelection(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential | null,
  deps: Pick<AntigravityUsageReadDeps, 'parseCredential' | 'matches'>
): boolean {
  const pending = vault.pendingAutomaticSelection
  const grant = pending && current && antigravityOAuthGrant(current)
  if (!grant || !current) {
    return false
  }
  const holder = vault.accounts.find(
    (account) =>
      (account.id === pending || account.id === vault.selectedAccountId) &&
      deps.matches(account, current)
  )
  if (!holder || antigravityOAuthGrant(deps.parseCredential(holder.credentials)) !== grant) {
    return false
  }
  vault.selectedAccountId = holder.id
  delete vault.pendingAutomaticSelection
  return true
}
