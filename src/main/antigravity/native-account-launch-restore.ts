import type { AntigravityAccountStore, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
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
  }>
  switchNative: (
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null
  ) => Promise<unknown>
  serialize: <T>(operation: () => Promise<T>, mayPrompt?: boolean) => Promise<T>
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
    const { vault, current } = await deps.reconcile(undefined, quietNow)
    seen.login = current
    const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
    if (!vault.selectedAccountId || (selected && current && deps.matches(selected, current))) {
      return vault.selectedAccountId ?? ''
    }
    const holders = current ? vault.accounts.filter((entry) => deps.matches(entry, current)) : []
    if (!selected || holders.length !== 1 || !deps.launchRestore) {
      throw new Error(ANTIGRAVITY_NATIVE_ACCOUNT_CHANGED)
    }
    if (deps.launchRestore.signInHoldsLogin()) {
      throw new Error('Antigravity sign-in is in progress. Finish it, then launch agy again.')
    }
    delete seen.login
    await deps.switchNative(selected, current)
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
