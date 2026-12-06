import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  resolveStoredAntigravityAccountProxy,
  type ResolvedAntigravityAccountProxy
} from './antigravity-account-proxy-env'
import {
  antigravityIsolatedProfileDir,
  hydrateAntigravityUsageProbeHome
} from './antigravity-isolated-profile'
import {
  persistAntigravityUsageReading,
  seedAntigravityCachedUsageWithActive
} from './native-account-usage-persistence'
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
  isSameAntigravityLogin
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

export type AntigravityIsolatedProbeAccount = {
  accountId: string
  /** Materialized isolated probe home (<profileDir>/usage-home) for host runtime; null for WSL or invalid proxy. */
  usageHomePath: string | null
  proxy: ResolvedAntigravityAccountProxy | null
}

export type AntigravityUsageSnapshot = {
  accounts: AntigravityAccountUsage[]
  login: AntigravityUsageLoginToken | null
  isolatedProbeAccount?: AntigravityIsolatedProbeAccount | null
}

export type AntigravityUsageRecordResult = {
  switched: boolean
  account: { id: string | null; email: string | null } | null
  accounts: AntigravityAccountUsage[]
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
  /** Optional host state directory for materializing isolated `<profileDir>/usage-home`. */
  stateDirectory?: () => string | null
  syncRefreshedCredential?: (accountId: string, contents: string) => Promise<boolean>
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
  const probeAccountId = activeAccountId ?? vault.selectedAccountId
  const probeAccount = probeAccountId
    ? vault.accounts.find((entry) => entry.id === probeAccountId)
    : undefined
  let isolatedProbeAccount: AntigravityIsolatedProbeAccount | null = null
  if (probeAccount) {
    const proxy = resolveStoredAntigravityAccountProxy(probeAccount)
    let usageHomePath: string | null = null
    if (target.runtime === 'host' && proxy?.kind !== 'invalid') {
      const stateDir = deps.stateDirectory?.() ?? null
      if (stateDir) {
        try {
          const hydrated = await hydrateAntigravityUsageProbeHome({
            profileDir: antigravityIsolatedProfileDir(stateDir, probeAccount.id),
            account: probeAccount,
            parseCredential: deps.parseCredential,
            syncRefreshedCredential: deps.syncRefreshedCredential
              ? (id, contents) => deps.syncRefreshedCredential!(id, contents).then(() => undefined)
              : undefined
          })
          usageHomePath = hydrated.usageHomePath
        } catch {
          usageHomePath = null
        }
      }
    }
    isolatedProbeAccount = {
      accountId: probeAccount.id,
      usageHomePath,
      proxy
    }
  }
  return {
    accounts: buildAntigravityAccountUsageList(vault, target, activeAccountId),
    login,
    isolatedProbeAccount
  }
}

export async function recordAntigravityUsageReading(
  deps: AntigravityUsageReadDeps,
  target: RateLimitRuntimeTarget,
  before: AntigravityUsageLoginToken,
  limits: ProviderRateLimits,
  signal?: AbortSignal,
  isolatedProbeAccount?: AntigravityIsolatedProbeAccount | null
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

  const finalVault = await persistAntigravityUsageReading(
    deps,
    vault,
    target,
    limits,
    account,
    isolatedProbeAccount
  )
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
  return seedAntigravityCachedUsageWithActive(deps, target, accountId, limits, async (vault) => {
    const { activeAccountId } = await resolvePromptFreeLogin(deps, vault, false)
    return activeAccountId
  })
}
