import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import {
  resolveAntigravityLoginEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { readingNeedsSignIn } from '../../shared/agent-usage/rate-limits/usage-sign-out'
import type { AntigravityLoginReader, AntigravityQuietRead } from './native-account-login-view'
import {
  antigravityCredentialLoginKey,
  antigravityOAuthGrant,
  buildAntigravityAccountUsageList,
  isSameAntigravityLogin,
  resolveRecordedAntigravityAccount,
  storedAntigravityReading,
  withStoredAntigravityReading
} from './native-account-usage-schema'

export {
  antigravityTargetMatchesFetchTarget,
  sanitizeStoredAntigravityUsage,
  type StoredAntigravityUsage
} from './native-account-usage-schema'

export type AntigravityUsageLoginToken = (
  | {
      kind: 'keychain'
      fingerprint: string
      /** `AntigravityLoginReader.rewrites` when read. */
      rewrites: number
      accountId: string | null
      email: string | null
    }
  | {
      kind: 'credential'
      credential: AntigravityNativeCredential
      key: string
      accountId: string | null
      email: string | null
    }
) & { oauthGrant?: string }

export type AntigravityUsageSnapshot = {
  accounts: AntigravityAccountUsage[]
  login: AntigravityUsageLoginToken | null
}

export type AntigravityUsageRecordResult = {
  switched: boolean
  account: { id: string | null; email: string | null } | null
  /** Null when the vault couldn't be read; the current roster stays. */
  accounts: AntigravityAccountUsage[] | null
}

export type AntigravityUsageReadDeps = {
  store: AntigravityAccountStore
  withVaultWrite?: <T>(operation: () => Promise<T>) => Promise<T>
  backend: {
    read(signal?: AbortSignal): Promise<AntigravityNativeCredential | null>
    readWithoutPrompt?(): Promise<AntigravityQuietRead>
  }
  logins: AntigravityLoginReader
  accountSwitchingEnabled: () => boolean
  parseCredential: (contents: string) => AntigravityNativeCredential
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
}

type PromptFreeLoginResult = {
  login: AntigravityUsageLoginToken | null
  activeAccountId: string | null
  subjectKnown?: boolean
  /** The read failed or timed out, so it neither confirms nor rules out a signed-in login. */
  unreadable?: true
}

export async function resolvePromptFreeLogin(
  deps: AntigravityUsageReadDeps,
  vault: AntigravityAccountVault,
  persistVerified: boolean,
  signal?: AbortSignal,
  rewrites = deps.logins.rewrites
): Promise<PromptFreeLoginResult> {
  if (signal?.aborted) {
    return { login: null, activeAccountId: null }
  }
  const credentialLogin = (
    credential: AntigravityNativeCredential | null
  ): PromptFreeLoginResult => {
    if (!credential) {
      return { login: null, activeAccountId: null }
    }
    const matched = vault.accounts.find((account) => deps.matches(account, credential))
    return {
      login: {
        kind: 'credential',
        credential,
        oauthGrant: deps.accountSwitchingEnabled() ? antigravityOAuthGrant(credential) : undefined,
        key: antigravityCredentialLoginKey(matched, credential),
        accountId: matched?.id ?? null,
        email: resolveAntigravityLoginEmail(credential, matched)
      },
      activeAccountId: matched?.id ?? null,
      subjectKnown: credential.identity !== null
    }
  }
  // Never call backend.read() when readWithoutPrompt exists (macOS Keychain would prompt).
  if (deps.backend.readWithoutPrompt) {
    const quiet = await deps.backend.readWithoutPrompt().catch(() => undefined)
    if (!quiet) {
      return { login: null, activeAccountId: null, unreadable: true }
    }
    if ('credential' in quiet) {
      return credentialLogin(quiet.credential)
    }
    const known = await deps.logins.known(
      vault,
      quiet.fingerprint,
      persistVerified,
      quiet.createdAt
    )
    const activeAccountId =
      known?.accountId && vault.accounts.some((account) => account.id === known.accountId)
        ? known.accountId
        : null
    const matched = activeAccountId
      ? vault.accounts.find((account) => account.id === activeAccountId)
      : undefined
    return {
      login: {
        kind: 'keychain',
        fingerprint: quiet.fingerprint,
        rewrites,
        oauthGrant: deps.accountSwitchingEnabled() && quiet.settled ? known?.oauthGrant : undefined,
        accountId: activeAccountId,
        email:
          known?.email ??
          (matched && known?.subject
            ? matched.email
            : matched
              ? resolveStoredAntigravityEmail(matched)
              : null)
      },
      activeAccountId,
      subjectKnown: Boolean(known?.subject)
    }
  }
  const credential = await deps.backend.read(signal).catch(() => undefined)
  return credential === undefined
    ? { login: null, activeAccountId: null, unreadable: true }
    : credentialLogin(credential)
}

/** Removals keep the vault file, so an empty vault gives no more reason to read agy's login than a missing one. */
export const hasSavedAntigravityAccounts = (vault: AntigravityAccountVault): boolean =>
  vault.accounts.length > 0

/** `savedOnly`: null, without reading agy's login, when the vault holds no saved accounts. */
export async function readAntigravityUsageSnapshot(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  persistVerified = false,
  signal?: AbortSignal,
  savedOnly = false
): Promise<AntigravityUsageSnapshot | null> {
  if (signal?.aborted) {
    return { accounts: [], login: null }
  }
  // Sample rewrites before reading the vault so a concurrent switch's forget() invalidates this read.
  const rewrites = deps.logins.rewrites
  const vault = await deps.store.read()
  if (signal?.aborted) {
    return { accounts: [], login: null }
  }
  if (savedOnly && !hasSavedAntigravityAccounts(vault)) {
    return null
  }
  const { login, activeAccountId } = await resolvePromptFreeLogin(
    deps,
    vault,
    persistVerified,
    signal,
    rewrites
  )
  return {
    accounts: buildAntigravityAccountUsageList(vault, target, activeAccountId),
    login
  }
}

export async function recordAntigravityUsageReading(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  before: AntigravityUsageLoginToken,
  limits: ProviderRateLimits,
  signal?: AbortSignal
): Promise<AntigravityUsageRecordResult | null> {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Aborted')
  }
  const vault = await deps.store.read()
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Aborted')
  }
  const after = await resolvePromptFreeLogin(deps, vault, true, signal)
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Aborted')
  }
  if (!after.login) {
    // An unreadable login neither proves nor rules out a switch: keep a quota-free reading such as a sign-in
    // hold, and drop quota without a roster so the generation and saved accounts stay put.
    if (after.unreadable) {
      return limits.status === 'ok' ? { switched: true, account: null, accounts: null } : null
    }
    const accounts = buildAntigravityAccountUsageList(vault, target, null)
    return { switched: true, account: null, accounts }
  }
  let account: { id: string | null; email: string | null } | null = null
  if (before.kind === 'credential') {
    if (
      after.login.kind !== 'credential' ||
      !isSameAntigravityLogin(before.credential, after.login.credential)
    ) {
      return {
        switched: true,
        account: null,
        accounts: buildAntigravityAccountUsageList(vault, target, after.activeAccountId)
      }
    }
    account = resolveRecordedAntigravityAccount(vault, before, { ...after, login: after.login })
  } else if (after.login.kind === 'keychain') {
    // A token agy refreshed in place during the read keeps the account, unless Orca rewrote it.
    if (
      after.login.rewrites === before.rewrites &&
      (after.login.fingerprint === before.fingerprint ||
        (after.activeAccountId !== null && after.activeAccountId === before.accountId))
    ) {
      account = resolveRecordedAntigravityAccount(vault, before, { ...after, login: after.login })
    } else if (
      after.login.rewrites !== before.rewrites ||
      (after.activeAccountId && before.accountId && after.activeAccountId !== before.accountId)
    ) {
      return {
        switched: true,
        account: null,
        accounts: buildAntigravityAccountUsageList(vault, target, after.activeAccountId)
      }
    }
  }

  let finalVault = vault
  const signedOut = limits.status !== 'ok' && readingNeedsSignIn(limits)
  if (account?.id && (limits.status === 'ok' || signedOut)) {
    const accountId = account.id
    const stampedAccount = account
    const afterLogin = after.login
    const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
    finalVault = await runWrite(async () => {
      const latest = await deps.store.read()
      const saved = latest.accounts.find((entry) => entry.id === accountId)
      if (saved && signedOut) {
        // Only the exact credential this read used is signed out; a newer saved sign-in or refreshed keychain item is not.
        const sameCredential =
          before.kind === 'credential'
            ? saved.credentials === before.credential.contents
            : afterLogin.kind === 'keychain' && afterLogin.fingerprint === before.fingerprint
        if (sameCredential && !(saved.updatedAt <= (saved.signedOutAt ?? -1))) {
          saved.signedOutAt = limits.updatedAt
          await deps.store.write(latest)
        }
      } else if (saved) {
        delete saved.signedOutAt
        const stamped = {
          ...limits,
          usageMetadata: { ...limits.usageMetadata, account: stampedAccount }
        }
        saved.usage = withStoredAntigravityReading(saved, target, stamped, 'active')
        await deps.store.write(latest)
      }
      return latest
    })
  }
  return {
    switched: false,
    account,
    accounts: buildAntigravityAccountUsageList(finalVault, target, after.activeAccountId)
  }
}

export async function seedAntigravityCachedUsage(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  accountId: string,
  limits: ProviderRateLimits
): Promise<AntigravityAccountUsage[]> {
  const runWrite = deps.withVaultWrite ?? ((op: () => Promise<AntigravityAccountVault>) => op())
  const vault = await runWrite(async () => {
    const latest = await deps.store.read()
    if (limits.status === 'ok') {
      const saved = latest.accounts.find((entry) => entry.id === accountId)
      const existing = saved ? storedAntigravityReading(saved, target) : null
      if (saved && (!existing || existing.updatedAt < limits.updatedAt)) {
        const account = { id: saved.id, email: resolveStoredAntigravityEmail(saved) }
        const stamped = { ...limits, usageMetadata: { ...limits.usageMetadata, account } }
        saved.usage = withStoredAntigravityReading(saved, target, stamped, 'active')
        await deps.store.write(latest)
      }
    }
    return latest
  })
  const { activeAccountId } = await resolvePromptFreeLogin(deps, vault, false)
  return buildAntigravityAccountUsageList(vault, target, activeAccountId)
}
