import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import type {
  AntigravityCredentialIdentity,
  AntigravityNativeCredential
} from './native-credential-codec'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  AntigravityLaunchRestoreError,
  type AntigravityLoginEvidence,
  type AntigravityLoginReader,
  type AntigravityQuietRead
} from './native-account-login-view'
import { AntigravityKeychainAccessError, withBriefKeychainAccess } from './native-macos-credentials'

export type AntigravityLaunchRestore = {
  /** True while Orca's own agy sign-in may have put a login it hasn't saved yet in the slot. */
  signInHoldsLogin: () => boolean
}

export type AntigravityLaunchPrepareDeps = {
  store: AntigravityAccountStore
  withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>
  readWithoutPrompt?: () => Promise<AntigravityQuietRead>
  logins: AntigravityLoginReader
  launchRestore?: AntigravityLaunchRestore
  isPrompting: () => boolean
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
  reconcile: (
    selectedId?: string,
    quiet?: AntigravityQuietRead
  ) => Promise<{
    vault: Awaited<ReturnType<AntigravityAccountStore['read']>>
    current: AntigravityNativeCredential | null
    fingerprint: string | null
    createdAt?: string
    identifiedByLookup: boolean
  }>
  identifyForLaunch: (
    current: AntigravityNativeCredential
  ) => Promise<AntigravityCredentialIdentity | null>
  readNative: () => Promise<AntigravityNativeCredential | null>
  saveCurrentLogin: (
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential,
    replacing: string
  ) => Promise<{
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential
    savedId: string | null
  }>
  switchNative: (
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null
  ) => Promise<unknown>
  serialize: <T>(operation: () => Promise<T>, mayPrompt?: boolean) => Promise<T>
}

const redactId = (id: string | null | undefined): string => (id ? id.slice(0, 8) : 'none')

function logNativeAccountMismatch(
  selectedId: string | null,
  selected: StoredAntigravityAccount | undefined,
  current: AntigravityNativeCredential | null,
  savedMatches: number,
  outcome: string
): void {
  console.warn('[antigravity] launch native account mismatch:', {
    selected: selected ? (selected.displayName ?? selected.email ?? 'unnamed') : 'missing',
    selectedId: redactId(selectedId),
    native: !current
      ? 'signed-out'
      : (current.identity?.email ?? (current.identity ? 'identified' : 'unidentified')),
    nativeSubject: redactId(current?.identity?.subject),
    savedMatches,
    outcome
  })
}

async function nativeLoginStillMatches(
  deps: AntigravityLaunchPrepareDeps,
  contents: string,
  fingerprint: string | null
): Promise<boolean> {
  if (deps.readWithoutPrompt) {
    const after = await deps.readWithoutPrompt()
    if ('credential' in after) {
      return after.credential?.contents === contents
    }
    return fingerprint !== null && after.fingerprint === fingerprint
  }
  return (await deps.readNative())?.contents === contents
}

async function saveUnsavedNativeLogin(
  deps: AntigravityLaunchPrepareDeps,
  current: AntigravityNativeCredential,
  fingerprint: string | null,
  identifiedByLookup: boolean,
  replacing: string
): Promise<
  | {
      status: 'saved'
      vault: AntigravityAccountVault
      current: AntigravityNativeCredential
      savedId: string
    }
  | { status: 'unidentified' | 'ambiguous' | 'changed' }
> {
  const neededLookup = identifiedByLookup || !current.identity
  const identity = current.identity ?? (await deps.identifyForLaunch(current))
  if (!identity?.subject) {
    return { status: 'unidentified' }
  }
  const identified = current.identity ? current : { ...current, identity }
  // Confirm native credentials did not change during network identity lookup without prompting keychain again.
  if (neededLookup && !(await nativeLoginStillMatches(deps, identified.contents, fingerprint))) {
    return { status: 'changed' }
  }
  const latest = await deps.store.read()
  if (latest.accounts.filter((entry) => deps.matches(entry, identified)).length > 1) {
    return { status: 'ambiguous' }
  }
  const saved = await deps.saveCurrentLogin(latest, identified, replacing)
  return saved.savedId
    ? { status: 'saved', vault: saved.vault, current: saved.current, savedId: saved.savedId }
    : { status: 'unidentified' }
}

export async function prepareAntigravityLoginForLaunch(
  deps: AntigravityLaunchPrepareDeps,
  options: { mayPrompt?: boolean; quiet?: boolean } = {}
): Promise<string | null> {
  const seen: AntigravityLoginEvidence = {}
  try {
    return await prepareLogin(deps, options, seen)
  } catch (error) {
    throw new AntigravityLaunchRestoreError(
      error,
      await deps.logins.holderAfterFailure(seen).catch(() => null)
    )
  }
}

async function prepareLogin(
  deps: AntigravityLaunchPrepareDeps,
  { mayPrompt = true, quiet = false }: { mayPrompt?: boolean; quiet?: boolean },
  seen: AntigravityLoginEvidence
): Promise<string | null> {
  const early = mayPrompt ? undefined : await deps.readWithoutPrompt?.()
  const settled = await deps.logins.settlesLaunch(early, false)
  if (settled !== null) {
    return settled
  }
  // Nobody asked (`quiet`): a login only a keychain read could name waits for the next launch.
  if (quiet && early && 'fingerprint' in early) {
    return null
  }
  if (early && 'fingerprint' in early && (deps.logins.briefAccessFailed || deps.isPrompting())) {
    throw new Error(
      "Checking agy's login for the selected account could ask for keychain access, so it was left as it is."
    )
  }
  const restore = async (): Promise<string> => {
    const quietNow = await deps.readWithoutPrompt?.()
    const settledNow = await deps.logins.settlesLaunch(quietNow, true)
    if (settledNow !== null) {
      return settledNow
    }
    const { vault, current, fingerprint, createdAt, identifiedByLookup } = await deps.reconcile(
      undefined,
      quietNow
    )
    seen.login = current
    const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
    if (!vault.selectedAccountId || (selected && current && deps.matches(selected, current))) {
      return vault.selectedAccountId ?? ''
    }
    const holders = current ? vault.accounts.filter((entry) => deps.matches(entry, current)) : []
    const warn = (outcome: string, login = current) =>
      logNativeAccountMismatch(vault.selectedAccountId, selected, login, holders.length, outcome)
    if (!selected || !current || holders.length > 1 || !deps.launchRestore) {
      warn(
        !selected
          ? 'blocked-no-selected'
          : !current
            ? 'blocked-signed-out'
            : holders.length > 1
              ? 'blocked-ambiguous'
              : 'blocked-no-restore'
      )
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    }
    if (deps.launchRestore.signInHoldsLogin()) {
      if (holders.length === 0) {
        warn('blocked-sign-in-in-progress')
      }
      throw new Error('Antigravity sign-in is in progress. Finish it, then launch agy again.')
    }
    if (holders.length === 0) {
      const saved = quiet
        ? null
        : await saveUnsavedNativeLogin(deps, current, fingerprint, identifiedByLookup, selected.id)
      if (!saved || saved.status !== 'saved') {
        warn(saved ? `blocked-${saved.status}` : 'blocked-quiet')
        throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
      }
      if (saved.vault.selectedAccountId !== saved.savedId) {
        throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
      }
      if (fingerprint !== null) {
        await deps.withVaultWrite(async () => {
          await deps.logins.known(await deps.store.read(), fingerprint, true, createdAt)
        })
      }
      warn('saved-and-launched-native', saved.current)
      return saved.savedId
    }
    delete seen.login
    await deps.switchNative(selected, current)
    await deps.withVaultWrite(async () => {
      const latest = await deps.store.read()
      deps.logins.syncVerifiedLogin(latest)
      await deps.store.write(latest)
    })
    if ((await deps.store.read()).selectedAccountId !== selected.id) {
      throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
    }
    return selected.id
  }
  const chatRestore = () =>
    withBriefKeychainAccess(restore).catch((error: unknown) => {
      deps.logins.briefAccessFailed ||= error instanceof AntigravityKeychainAccessError
      throw error
    })
  return deps.serialize(mayPrompt ? restore : chatRestore, mayPrompt)
}
