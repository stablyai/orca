import { openSwitchTracker, type AntigravityLaunchRestore } from '../accounts/native-account-drift'
import type { AgyQuotaRefusal } from '../accounts/agy-quota-group'
import type { AntigravityLoginReader } from '../accounts/native-account-login-view'
import type {
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../accounts/native-account-store'
import type { AntigravityUsageReadDeps } from '../accounts/native-account-usage-reading'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant } from '../accounts/native-account-usage-schema'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  AntigravityCredentialWriteRefused,
  markPublishedError
} from './native-file-credential-stage'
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
export class AntigravitySelectionSuperseded extends Error {
  /** `busy`: other account work held the service; a later attempt may run. */
  constructor(readonly busy = false) {
    super()
  }
}
/** Automatic selection needs a person first: a brief keychain read failed, or the backend can't
 *  switch without one. */
export class AntigravityAutomaticSelectionBlocked extends AntigravitySelectionSuperseded {}

/** Why an automatic selection can't run now: `busy` passes once other account work ends;
 *  `keychain` waits for a person. */
export type AntigravityAutomaticSelectionBlock = 'busy' | 'keychain' | null
export type AntigravitySelectionKind = 'chat' | 'terminal'

export function antigravityAutomaticSelectionGate(
  state: () => {
    backend: AntigravityCredentialBackend
    briefAccessFailed: boolean
    pending: (kind?: AntigravitySelectionKind) => number
  }
) {
  const now = (kind?: AntigravitySelectionKind): AntigravityAutomaticSelectionBlock => {
    const { backend, briefAccessFailed, pending } = state()
    return !backend.automaticSelection || briefAccessFailed
      ? 'keychain'
      : pending(kind) > 0
        ? 'busy'
        : null
  }
  return {
    now,
    /** Also asks the backend; a check that didn't answer in time counts as busy. */
    check: async (kind?: AntigravitySelectionKind): Promise<AntigravityAutomaticSelectionBlock> =>
      now(kind) ??
      ((ready) => (ready === 'timeout' ? 'busy' : ready ? now(kind) : 'keychain'))(
        await state().backend.automaticSelection!()
      ),
    rejection: (block: 'busy' | 'keychain') =>
      Promise.reject(
        block === 'busy'
          ? new AntigravitySelectionSuperseded(true)
          : new AntigravityAutomaticSelectionBlocked()
      )
  }
}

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
  return (
    !(error instanceof Error && 'published' in error && error.published === true) &&
    (error instanceof AntigravitySelectionSuperseded ||
      error instanceof AntigravityKeychainAccessError ||
      error instanceof AntigravityCredentialWriteRefused ||
      (error instanceof Error && error.message === ANTIGRAVITY_CREDENTIAL_CONFLICT))
  )
}
export type AntigravitySelectionGuard = {
  source: string
  kind?: AntigravitySelectionKind
  /** The limit that moves the host off `source`; only its saved reading uses this. */
  refusal?: AgyQuotaRefusal
  prepare: () => Promise<(() => void) | undefined>
}
export type AntigravityCredentialBackend = AntigravityUsageReadDeps['backend'] & {
  parse?(contents: string): AntigravityNativeCredential
  write(contents: string, expected: string | null, beforeWrite?: () => void): Promise<void>
  /** Prompt-free publication that honors beforeWrite at the credential boundary; `timeout` when
   *  the check didn't answer in time, so a later one may pass. */
  automaticSelection?: () => Promise<boolean | 'timeout'>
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
  isSelected: (login: AntigravityNativeCredential) => boolean,
  logins: Pick<AntigravityLoginReader, 'read' | 'note' | 'forget'>,
  wrote?: () => void,
  beforeWrite?: () => void,
  onReadback?: () => () => void
): Promise<AntigravityNativeCredential> {
  let didWrite = false
  if (!current || !isSelected(current)) {
    // Written in place, the keychain item keeps its `cdat`: unname its login before it changes.
    await logins.forget()
    await writeAntigravitySelectionCredential(backend, selected, current, wrote, beforeWrite)
    didWrite = true
  }
  try {
    const confirm = onReadback?.()
    const { current: readback, fingerprint, createdAt } = await logins.read()
    logins.note(fingerprint, readback, createdAt)
    if (!readback || !isSelected(readback)) {
      throw new Error(
        'Antigravity account switching could not be verified; refresh before retrying.'
      )
    }
    confirm?.()
    return readback
  } catch (error) {
    throw didWrite ? markPublishedError(error) : error
  }
}

function matchesGuardedAntigravityHolder(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  accounts: readonly StoredAntigravityAccount[],
  deps: Pick<AntigravityUsageReadDeps, 'parseCredential' | 'resolveLogin'>
): boolean {
  const resolved = deps.resolveLogin(accounts, current)
  if (resolved.status !== 'match' || resolved.account.id !== account.id) {
    return false
  }
  let saved: AntigravityNativeCredential
  try {
    saved = deps.parseCredential(account.credentials)
  } catch {
    return false
  }
  const currentGrant = antigravityOAuthGrant(current)
  const savedGrant = antigravityOAuthGrant(saved)
  return currentGrant !== undefined || savedGrant !== undefined
    ? currentGrant !== undefined && currentGrant === savedGrant
    : current.authMethod === 'gcp' &&
        saved.authMethod === 'gcp' &&
        saved.contents === current.contents
}

async function settlePendingAutomaticSelection(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential | null,
  deps: Pick<AntigravityUsageReadDeps, 'store' | 'parseCredential' | 'resolveLogin'> & {
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
  }
): Promise<{ settled: boolean; selectionMoved: boolean }> {
  if (!vault.pendingAutomaticSelection) {
    return { settled: true, selectionMoved: false }
  }
  if (!current) {
    return { settled: false, selectionMoved: false }
  }
  let selectionMoved = false
  const settled = await deps.withVaultWrite(async () => {
    const latest = await deps.store.read()
    const beforeSelection = latest.selectedAccountId
    const done = reconcilePendingAntigravitySelection(latest, current, deps)
    if (done) {
      selectionMoved = latest.selectedAccountId !== beforeSelection
      await deps.store.write(latest)
    }
    return done
  })
  return { settled, selectionMoved }
}

export function requireVerifiedLogin<T extends AntigravityAccountLogin>(result: T): T {
  if (result.vault.pendingAutomaticSelection) {
    throw new Error('Antigravity account switching could not be verified; refresh before retrying.')
  }
  return result
}
export async function commitAntigravityAccountSelection(
  id: string,
  login: AntigravityAccountLogin,
  switched: AntigravityAccountSwitchedCallback | undefined,
  guard: AntigravitySelectionGuard | undefined,
  deps: AntigravityUsageReadDeps & {
    stillIdle: () => boolean
    keepUnsavedLogin: (login: AntigravityAccountLogin) => Promise<AntigravityAccountVault>
    switchNative: (
      selected: StoredAntigravityAccount,
      current: AntigravityNativeCredential | null,
      wrote?: () => void,
      beforeWrite?: () => void,
      onReadback?: () => () => void,
      accounts?: readonly StoredAntigravityAccount[]
    ) => Promise<AntigravityNativeCredential>
    updateSnapshot: (vault: AntigravityAccountVault, readback: AntigravityNativeCredential) => void
    withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
    launchRestore?: AntigravityLaunchRestore
  }
): Promise<AntigravityAccountLogin> {
  const { current } = login
  const selected = login.vault.accounts.find((account) => account.id === id)
  if (!selected) {
    throw new Error('Antigravity account was not found.')
  }
  const previousSelected = login.vault.selectedAccountId ?? null
  // Resolved before the save below: terminals left on an unsaved login restart only when it reports null.
  const prev = current ? deps.resolveLogin(login.vault.accounts, current) : null
  const previousNative = prev?.status === 'match' ? prev.account.id : null
  const vault = !guard && prev?.status === 'none' ? await deps.keepUnsavedLogin(login) : login.vault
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
    // A crash can leave a half-done automatic selection; the login just read says which account won.
    const { settled, selectionMoved } = await settlePendingAutomaticSelection(vault, current, deps)
    if (
      !deps.accountSwitchingEnabled() ||
      !settled ||
      !current ||
      selectionMoved ||
      previousNative === selected.id
    ) {
      throw new AntigravitySelectionSuperseded()
    }
    if (!deps.stillIdle()) {
      throw new AntigravitySelectionSuperseded(true)
    }
    deps.parseCredential(selected.credentials)
    const sourceAccount = vault.accounts.find((a) => a.id === guard.source)
    const sourceMatchesInitial =
      previousNative === guard.source &&
      Boolean(sourceAccount) &&
      matchesGuardedAntigravityHolder(sourceAccount!, current, vault.accounts, deps)
    if (sourceMatchesInitial && !deps.stillIdle()) {
      throw new AntigravitySelectionSuperseded(true)
    }
    const commit = sourceMatchesInitial && (await guard.prepare())
    if (!commit || !deps.accountSwitchingEnabled()) {
      throw new AntigravitySelectionSuperseded()
    }
    await deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      delete latest.pendingManualSelection
      await deps.store.write({ ...latest, pendingAutomaticSelection: id })
    })
    beforeWrite = () => {
      if (!deps.accountSwitchingEnabled() || !deps.stillIdle()) {
        throw new AntigravitySelectionSuperseded(deps.accountSwitchingEnabled())
      }
      commit()
      publishing = true
    }
  } else if (previousNative !== id && previousSelected !== id) {
    await deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      delete latest.verifiedLogin
      delete latest.pendingAutomaticSelection
      await deps.store.write({ ...latest, pendingManualSelection: id })
    })
  }
  const sw = openSwitchTracker(deps.launchRestore, id)
  const rollback = async (error: unknown): Promise<never> => {
    if (guard && (!publishing || (!reported && isDefinitePrePublishFailure(error)))) {
      await deps.withVaultWrite(async () => {
        const latest = await deps.store.read()
        delete latest.verifiedLogin
        delete latest.pendingAutomaticSelection
        await deps.store.write(latest)
      })
    } else if (guard && publishing && !reported) {
      wrote()
    }
    return sw.rethrow(reported && previousSelected === id, error)
  }
  const readback = await deps
    .switchNative(selected, current, wrote, beforeWrite, sw.onReadback, vault.accounts)
    .catch((error: unknown) => rollback(error).finally(sw.end))
  let latestPrevious: string | null = null
  const latest = await deps
    .withVaultWrite(async () => {
      const next = await deps.store.read()
      const verified = deps.resolveLogin(next.accounts, readback)
      if (verified.status !== 'match' || verified.account.id !== id) {
        throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
      }
      latestPrevious = next.selectedAccountId ?? null
      next.selectedAccountId = id
      delete next.pendingAutomaticSelection
      delete next.pendingManualSelection
      deps.updateSnapshot(next, readback)
      const applied = deps.logins.applyVerified(next, readback)
      if (!applied.matched) {
        delete next.verifiedLogin
      }
      if (latestPrevious === id) {
        deps.launchRestore?.onLoginObserved?.(id, sw.observedAt(), { sync: false })
      }
      await deps.store.write(next)
      applied.finish()
      return next
    })
    .catch((error: unknown) => sw.rethrow(previousSelected === id, error))
    .finally(sw.end)
  if (!reported && latestPrevious !== id) {
    switched?.(latestPrevious)
  }
  return { vault: latest, current: readback }
}
export function reconcilePendingAntigravitySelection(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential | null,
  deps: Pick<AntigravityUsageReadDeps, 'parseCredential' | 'resolveLogin'>
): boolean {
  const pending = vault.pendingAutomaticSelection
  const holders =
    pending && current
      ? vault.accounts.filter(
          (a) =>
            (a.id === pending ||
              vault.selectedAccountId === null ||
              a.id === vault.selectedAccountId) &&
            matchesGuardedAntigravityHolder(a, current, vault.accounts, deps)
        )
      : []
  if (holders.length !== 1) {
    return false
  }
  if (vault.selectedAccountId !== null || holders[0].id === pending) {
    vault.selectedAccountId = holders[0].id
  }
  delete vault.pendingAutomaticSelection
  return true
}
