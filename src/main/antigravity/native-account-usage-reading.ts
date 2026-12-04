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
import type { AntigravityNativeCredential } from './native-credential-codec'
import type { AntigravityLoginReader, AntigravityQuietRead } from './native-account-login-view'
import {
  antigravityCredentialLoginKey,
  antigravityOAuthGrant,
  buildAntigravityAccountUsageList,
  isSameAntigravityLogin,
  isSameAntigravityUsageTarget,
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
  accounts: AntigravityAccountUsage[]
}

export type AntigravityUsageReadDeps = {
  store: AntigravityAccountStore
  backend: {
    read(signal?: AbortSignal): Promise<AntigravityNativeCredential | null>
    readWithoutPrompt?(): Promise<AntigravityQuietRead>
  }
  logins: AntigravityLoginReader
  accountSwitchingEnabled: () => boolean
  parseCredential: (contents: string) => AntigravityNativeCredential
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean
}

export async function resolvePromptFreeLogin(
  deps: AntigravityUsageReadDeps,
  vault: AntigravityAccountVault,
  persistVerified: boolean,
  signal?: AbortSignal
): Promise<{ login: AntigravityUsageLoginToken | null; activeAccountId: string | null }> {
  if (signal?.aborted) {
    return { login: null, activeAccountId: null }
  }
  const credentialLogin = (
    credential: AntigravityNativeCredential | null
  ): { login: AntigravityUsageLoginToken | null; activeAccountId: string | null } => {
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
        email: credential.identity?.email ?? matched?.email ?? null
      },
      activeAccountId: matched?.id ?? null
    }
  }
  // Never call backend.read() when readWithoutPrompt exists (macOS Keychain would prompt).
  if (deps.backend.readWithoutPrompt) {
    const quiet = await deps.backend.readWithoutPrompt().catch(() => undefined)
    if (!quiet) {
      return { login: null, activeAccountId: null }
    }
    if ('credential' in quiet) {
      return credentialLogin(quiet.credential)
    }
    const known = await deps.logins.known(vault, quiet.fingerprint, persistVerified)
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
        oauthGrant: deps.accountSwitchingEnabled() && quiet.settled ? known?.oauthGrant : undefined,
        accountId: activeAccountId,
        email: known?.email ?? matched?.email ?? null
      },
      activeAccountId
    }
  }
  const credential = await deps.backend.read(signal).catch(() => null)
  return credentialLogin(credential)
}

export async function readAntigravityUsageSnapshot(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  persistVerified = false,
  signal?: AbortSignal
): Promise<AntigravityUsageSnapshot> {
  if (signal?.aborted) {
    return { accounts: [], login: null }
  }
  const vault = await deps.store.read()
  if (signal?.aborted) {
    return { accounts: [], login: null }
  }
  const { login, activeAccountId } = await resolvePromptFreeLogin(
    deps,
    vault,
    persistVerified,
    signal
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
): Promise<AntigravityUsageRecordResult> {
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
    return {
      switched: true,
      account: null,
      accounts: buildAntigravityAccountUsageList(vault, target, null)
    }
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
    const accountId =
      after.activeAccountId ??
      (before.accountId && vault.accounts.some((entry) => entry.id === before.accountId)
        ? before.accountId
        : null)
    account = { id: accountId, email: after.login.email ?? before.email }
  } else if (after.login.kind === 'keychain') {
    if (after.login.fingerprint === before.fingerprint) {
      const accountId =
        after.activeAccountId ??
        (before.accountId && vault.accounts.some((entry) => entry.id === before.accountId)
          ? before.accountId
          : null)
      account = { id: accountId, email: after.login.email ?? before.email }
    } else if (
      after.activeAccountId &&
      before.accountId &&
      after.activeAccountId !== before.accountId
    ) {
      return {
        switched: true,
        account: null,
        accounts: buildAntigravityAccountUsageList(vault, target, after.activeAccountId)
      }
    }
  }

  if (account?.id && limits.status === 'ok') {
    const saved = vault.accounts.find((entry) => entry.id === account.id)
    if (saved) {
      const quota = deps.accountSwitchingEnabled()
        ? limits.usageMetadata?.antigravityQuota
        : undefined
      const grant = before.oauthGrant
      const trusted =
        quota &&
        grant &&
        target.runtime === 'host' &&
        target.wslDistro === null &&
        limits.usageMetadata?.authProvenance === 'host' &&
        limits.error === null &&
        !limits.extraUsage &&
        before.accountId === saved.id &&
        after.login.accountId === saved.id &&
        after.login.oauthGrant === grant &&
        antigravityOAuthGrant(deps.parseCredential(saved.credentials)) === grant
      saved.usage = withStoredAntigravityReading(
        saved,
        target,
        { ...limits, usageMetadata: { ...limits.usageMetadata, account } },
        trusted ? { ...quota, grant, accountId: saved.id } : undefined
      )
      await deps.store.write(vault)
    }
  }
  return {
    switched: false,
    account,
    accounts: buildAntigravityAccountUsageList(vault, target, after.activeAccountId)
  }
}

export async function seedAntigravityCachedUsage(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  accountId: string,
  limits: ProviderRateLimits
): Promise<AntigravityAccountUsage[]> {
  const vault = await deps.store.read()
  if (limits.status === 'ok') {
    const saved = vault.accounts.find((entry) => entry.id === accountId)
    const recorded = saved?.usage?.find((entry) =>
      isSameAntigravityUsageTarget(entry.target, target)
    )
    if (
      saved &&
      !(
        deps.accountSwitchingEnabled() &&
        recorded?.quotaEvidence &&
        recorded.rateLimits.updatedAt >= limits.updatedAt
      )
    ) {
      saved.usage = withStoredAntigravityReading(saved, target, {
        ...limits,
        usageMetadata: {
          ...limits.usageMetadata,
          account: { id: saved.id, email: saved.email }
        }
      })
      await deps.store.write(vault)
    }
  }
  const { activeAccountId } = await resolvePromptFreeLogin(deps, vault, false)
  return buildAntigravityAccountUsageList(vault, target, activeAccountId)
}
