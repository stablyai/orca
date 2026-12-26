import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import {
  resolveCredentialEmail,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import type { AntigravityLoginResolver } from './native-account-state'
import { isRemovedLogin } from './native-account-removed-logins'
import { ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED } from '../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  AntigravityLaunchRestoreError,
  type AntigravityLoginEvidence,
  type AntigravityLoginReader,
  type AntigravityQuietRead
} from './native-account-login-view'
import {
  AntigravityKeychainAccessError,
  withBriefKeychainAccess
} from '../credentials/native-macos-credentials'
import {
  finalizeAdoptedLogin,
  openSwitchTracker,
  withSwitchWindow,
  type AntigravityLaunchRestore,
  type SwitchHandle
} from './native-account-drift'

export {
  restoresAtLaunch,
  syncAntigravityDriftingAccounts,
  withSwitchWindow,
  type AntigravityLaunchRestore
} from './native-account-drift'

export type AntigravityLaunchPrepareDeps = {
  store: AntigravityAccountStore
  readWithoutPrompt?: () => Promise<AntigravityQuietRead>
  logins: AntigravityLoginReader
  launchRestore?: AntigravityLaunchRestore
  isPrompting: () => boolean
  resolveLogin: AntigravityLoginResolver
  reconcile: (
    selectedId?: string,
    quiet?: AntigravityQuietRead
  ) => Promise<{
    vault: Awaited<ReturnType<AntigravityAccountStore['read']>>
    current: AntigravityNativeCredential | null
    fingerprint: string | null
  }>
  persistVerifiedLogin: () => Promise<void>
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
    current: AntigravityNativeCredential | null,
    wrote?: () => void,
    beforeWrite?: () => void,
    onReadback?: () => () => void,
    accounts?: readonly StoredAntigravityAccount[]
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
      : current.identity
        ? (current.identity.email ?? 'identified')
        : (resolveCredentialEmail(current) ?? 'unidentified'),
    nativeSubject: redactId(current?.identity?.subject),
    savedMatches,
    outcome
  })
}

async function nativeLoginStillMatches(
  readWithoutPrompt: () => Promise<AntigravityQuietRead>,
  contents: string,
  fingerprint: string | null
): Promise<boolean> {
  const after = await readWithoutPrompt()
  if ('credential' in after) {
    return after.credential?.contents === contents
  }
  return fingerprint !== null ? after.fingerprint === fingerprint : true
}
async function saveUnsavedNativeLogin(
  deps: AntigravityLaunchPrepareDeps,
  current: AntigravityNativeCredential,
  replacing: string
): Promise<
  | {
      status: 'saved'
      vault: AntigravityAccountVault
      current: AntigravityNativeCredential
      savedId: string
    }
  | { status: 'unidentified' | 'ambiguous' }
> {
  if (!current.identity?.subject && !resolveCredentialEmail(current)) {
    return { status: 'unidentified' }
  }
  const latest = await deps.store.read()
  if (deps.resolveLogin(latest.accounts, current).status === 'ambiguous') {
    return { status: 'ambiguous' }
  }
  const saved = await deps.saveCurrentLogin(latest, current, replacing)
  return saved.savedId
    ? { status: 'saved', vault: saved.vault, current: saved.current, savedId: saved.savedId }
    : { status: 'unidentified' }
}

async function adoptSavedNativeLogin(
  deps: AntigravityLaunchPrepareDeps,
  current: AntigravityNativeCredential,
  fingerprint: string | null,
  replacing: string
) {
  if (
    deps.readWithoutPrompt &&
    !(await nativeLoginStillMatches(deps.readWithoutPrompt, current.contents, fingerprint))
  ) {
    return { status: 'changed' as const }
  }
  const latest = await deps.store.read()
  const resolved = deps.resolveLogin(latest.accounts, current)
  if (resolved.status !== 'match') {
    return resolved.status === 'ambiguous'
      ? { status: 'ambiguous' as const }
      : { status: 'missing' as const }
  }
  const saved = await deps.saveCurrentLogin(latest, current, replacing)
  return saved.savedId
    ? { status: 'adopted' as const, ...saved, savedId: saved.savedId }
    : { status: 'missing' as const }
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
  const earlyAt = deps.launchRestore?.driftGeneration?.()
  const early = mayPrompt ? undefined : await deps.readWithoutPrompt?.()
  const settled = await deps.logins.settlesLaunch(early, false)
  if (settled !== null) {
    if (settled) {
      deps.launchRestore?.onLoginObserved?.(settled, earlyAt)
    }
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
  const restore = async (outerSwitch?: SwitchHandle): Promise<string | null> => {
    const observedAt = deps.launchRestore?.driftGeneration?.()
    const quietNow = await deps.readWithoutPrompt?.()
    const settledNow = await deps.logins.settlesLaunch(quietNow, true)
    if (settledNow !== null) {
      if (settledNow) {
        deps.launchRestore?.onLoginObserved?.(settledNow, observedAt)
      }
      return settledNow
    }
    const readAt =
      quietNow && 'credential' in quietNow ? observedAt : deps.launchRestore?.driftGeneration?.()
    const { vault, current, fingerprint } = await deps.reconcile(undefined, quietNow)
    outerSwitch?.confirmReadback(readAt)
    seen.login = current
    const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
    const resolved = current
      ? deps.resolveLogin(vault.accounts, current)
      : ({ status: 'none' } as const)
    const savedMatches =
      resolved.status === 'match'
        ? 1
        : resolved.status === 'ambiguous'
          ? resolved.matches.length
          : 0
    if (
      !vault.selectedAccountId ||
      (selected && resolved.status === 'match' && resolved.account.id === selected.id)
    ) {
      if (vault.selectedAccountId) {
        deps.launchRestore?.onLoginObserved?.(vault.selectedAccountId, readAt)
      }
      return vault.selectedAccountId ?? ''
    }
    const warn = (outcome: string, login = current) =>
      logNativeAccountMismatch(vault.selectedAccountId, selected, login, savedMatches, outcome)
    if (!selected || !current || resolved.status === 'ambiguous' || !deps.launchRestore) {
      warn(
        !selected
          ? 'blocked-no-selected'
          : !current
            ? 'blocked-signed-out'
            : resolved.status === 'ambiguous'
              ? 'blocked-ambiguous'
              : 'blocked-no-restore'
      )
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    }
    if (deps.launchRestore.signInHoldsLogin()) {
      if (resolved.status === 'none') {
        warn('blocked-sign-in-in-progress')
      }
      throw new Error('Antigravity sign-in is in progress. Finish it, then launch agy again.')
    }
    if (resolved.status === 'none' && (quiet || !isRemovedLogin(vault, current))) {
      const saved = quiet ? null : await saveUnsavedNativeLogin(deps, current, selected.id)
      if (!saved || saved.status !== 'saved') {
        warn(saved ? `blocked-${saved.status}` : 'blocked-quiet')
        throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
      }
      return finalizeAdoptedLogin(deps, saved, fingerprint, warn, 'saved-and-launched-native')
    }
    if (resolved.status === 'match' && !deps.launchRestore.mayHaveDrifted(resolved.account.id)) {
      const holder = resolved.account
      if (quiet) {
        deps.launchRestore.onLoginObserved?.(holder.id, observedAt)
        warn('skipped-quiet-external')
        return null
      }
      const adopted = await adoptSavedNativeLogin(deps, current, fingerprint, selected.id)
      if (adopted.status !== 'adopted') {
        warn(`blocked-${adopted.status}`)
        throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
      }
      return finalizeAdoptedLogin(deps, adopted, fingerprint, warn, 'adopted-saved-native')
    }
    delete seen.login
    const sw = openSwitchTracker(deps.launchRestore, selected.id, outerSwitch)
    let wrote = false
    const markWrote = () => {
      wrote = true
    }
    try {
      await deps.switchNative(
        selected,
        current,
        markWrote,
        undefined,
        sw.onReadback,
        vault.accounts
      )
      if ((await deps.store.read()).selectedAccountId !== selected.id) {
        throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
      }
    } catch (error) {
      sw.rethrow(wrote, error)
    }
    deps.launchRestore.onLoginObserved?.(selected.id, sw.observedAt())
    await deps.persistVerifiedLogin()
    return selected.id
  }
  const runRestore = () => withSwitchWindow(deps.launchRestore, null, restore)
  const chatRestore = () =>
    withBriefKeychainAccess(runRestore).catch((error: unknown) => {
      deps.logins.briefAccessFailed ||= error instanceof AntigravityKeychainAccessError
      throw error
    })
  return deps.serialize(mayPrompt ? runRestore : chatRestore, mayPrompt)
}
